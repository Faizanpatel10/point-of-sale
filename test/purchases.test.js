import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createProduct } from '../src/lib/products.js';
import { stockLevel } from '../src/lib/stock.js';
import {
  unitCostFromPack,
  marginTenthsPct,
  formatMarginPct,
  findOrCreateSupplier,
  recordPurchase,
  marginAlerts,
} from '../src/lib/purchases.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function start(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
  };
  return { base, stop };
}

const post = (base, path, fields, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
const get = (base, path, cookie = '') => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('unitCostFromPack and margin math stay integer-only with nearest-cent rounding', () => {
  // 24 Cokes for R180.00 -> R7.50 per can
  assert.equal(unitCostFromPack(18000, 24), 750);
  // R10.00 for 3 units -> 333.33c -> 333c
  assert.equal(unitCostFromPack(1000, 3), 333);
  // R20.00 for 3 units -> 666.66c -> 667c
  assert.equal(unitCostFromPack(2000, 3), 667);
  // Bread cost R14 -> R17 selling = 17.6%; cost R16 -> R17 selling = 5.9%
  assert.equal(marginTenthsPct(1400, 1700), 176);
  assert.equal(formatMarginPct(176), '17.6%');
  assert.equal(marginTenthsPct(1600, 1700), 59);
  assert.equal(formatMarginPct(59), '5.9%');
});

test('recordPurchase increases stock, updates cost, and flags margin squeeze when cost rises', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const manager = createUser(db, { name: 'Mo', pin: '2222', role: 'manager' });
  const breadId = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 1400,
    price_cents: 1700,
  });
  const cokeId = createProduct(db, {
    name: 'Coke 330ml',
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 700,
    price_cents: 1200,
  });
  const supplierId = findOrCreateSupplier(db, { name: 'Makro' });

  const result = recordPurchase(db, {
    supplierId,
    invoiceNumber: 'INV-1042',
    date: '2026-11-24',
    items: [
      { productId: breadId, qtyPacks: 10, packSize: 1, costPerPackCents: 1600 },
      { productId: cokeId, qtyPacks: 2, packSize: 24, costPerPackCents: 18000 },
    ],
    userId: manager,
  });

  assert.equal(stockLevel(db, breadId), 10);
  assert.equal(stockLevel(db, cokeId), 48);
  assert.equal(db.prepare('SELECT cost_cents FROM products WHERE id = ?').get(breadId).cost_cents, 1600);
  assert.equal(db.prepare('SELECT cost_cents FROM products WHERE id = ?').get(cokeId).cost_cents, 750);
  assert.equal(result.totalCents, 10 * 1600 + 2 * 18000);

  // Both rose in cost, so both appear in alerts; bread dropped from 17.6% to 5.9%.
  const breadAlert = result.alerts.find((a) => a.productId === breadId);
  assert.ok(breadAlert, 'bread cost increase produced a margin alert');
  assert.equal(breadAlert.oldCostCents, 1400);
  assert.equal(breadAlert.newCostCents, 1600);
  assert.equal(breadAlert.oldMarginTenths, 176);
  assert.equal(breadAlert.newMarginTenths, 59);

  // Standing marginAlerts() also catches bread (5.9% < 10%).
  const standing = marginAlerts(db);
  assert.ok(standing.some((a) => a.productId === breadId));
  db.close();
});

test('purchases screens allow managers/owners to capture invoices and refuse cashiers', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Mo', pin: '2222', role: 'manager' });
  createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  const breadCat = db.prepare("SELECT id FROM categories WHERE name = 'Bread'").get().id;
  const breadId = createProduct(db, {
    name: 'Brown bread',
    category_id: breadCat,
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 1400,
    price_cents: 1700,
  });
  const { base, stop } = await start(db);

  try {
    const manager = await signIn(base, 'Mo', '2222');
    const cashier = await signIn(base, 'Suraya', '3691');

    assert.equal((await get(base, '/purchases', cashier)).status, 403);
    assert.equal((await get(base, '/purchases/new', cashier)).status, 403);

    const captured = await post(
      base,
      '/purchases',
      {
        supplier_name: 'Albany Bakery',
        invoice_number: 'ALB-88',
        date: '2026-11-24',
        product_id_0: String(breadId),
        qty_packs_0: '20',
        pack_size_0: '1',
        cost_per_pack_0: '16.00',
      },
      manager
    );
    assert.equal(captured.status, 302);
    const detailUrl = captured.headers.get('location');
    assert.match(detailUrl, /^\/purchases\/\d+/);

    const detail = await (await get(base, detailUrl, manager)).text();
    assert.match(detail, /Albany Bakery/);
    assert.match(detail, /ALB-88/);
    assert.match(detail, /R320\.00/);
    assert.match(detail, /5\.9%/, 'margin squeeze alert shown on captured invoice');

    const index = await (await get(base, '/purchases', manager)).text();
    assert.match(index, /ALB-88/);
    assert.match(index, /Brown bread/);
  } finally {
    await stop();
  }
});
