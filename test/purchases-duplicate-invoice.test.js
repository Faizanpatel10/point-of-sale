import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { stockLevel } from '../src/lib/stock.js';
import { createUser } from '../src/lib/users.js';
import { findOrCreateSupplier, recordPurchase } from '../src/lib/purchases.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// The same supplier's invoice captured twice would receive the same delivery
// twice: stock too high, cost and margin figures wrong, and nothing to show
// it. Invoice numbers belong to the supplier that wrote them, so the same
// number from a different supplier is a different invoice.
function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const manager = createUser(db, { name: 'Mandla', pin: '5937', role: 'manager' });
  const productId = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const acme = findOrCreateSupplier(db, { name: 'Acme Bakery' });
  const capture = (overrides = {}) =>
    recordPurchase(db, {
      supplierId: acme,
      invoiceNumber: 'INV-1001',
      date: '2026-12-20',
      items: [{ productId, qtyPacks: 2, packSize: 10, costPerPackCents: 16500, newPriceCents: null }],
      userId: manager,
      ...overrides,
    });
  return { db, manager, productId, acme, capture };
}

test('the same invoice from the same supplier is refused, and the first record is untouched', () => {
  const { db, productId, capture } = shop();
  const first = capture();

  assert.throws(
    () => capture({ date: '2026-12-21' }),
    (error) => isRefusal(error, 'INVALID') && /already captured/.test(error.message) && /INV-1001/.test(error.message) && /2026-12-20/.test(error.message) && /Mandla/.test(error.message)
  );

  assert.equal(stockLevel(db, productId), 20, 'the delivery was received once');
  assert.deepEqual(db.prepare('SELECT id, invoice_number, date, total_cents FROM purchases').all(), [
    { id: first.purchaseId, invoice_number: 'INV-1001', date: '2026-12-20', total_cents: 33000 },
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM purchase_items').get().n, 1);
  db.close();
});

test('capitals and spacing do not make an invoice number new', () => {
  const { db, productId, capture } = shop();
  capture({ invoiceNumber: 'INV-1001' });

  for (const typed of ['inv-1001', '  INV-1001  ', 'Inv - 1001', 'INV 1001'.replace(' ', '-')]) {
    assert.throws(() => capture({ invoiceNumber: typed }), (error) => isRefusal(error, 'INVALID') && /already captured/.test(error.message), typed);
  }
  assert.equal(stockLevel(db, productId), 20);
  db.close();
});

test('the same supplier typed in other capitals is still the same supplier', () => {
  const { db, capture } = shop();
  capture();

  const same = findOrCreateSupplier(db, { name: 'ACME BAKERY ' });
  assert.throws(() => capture({ supplierId: same }), (error) => isRefusal(error, 'INVALID'));
  db.close();
});

test('another supplier may use the same invoice number', () => {
  const { db, productId, capture } = shop();
  capture();
  const other = findOrCreateSupplier(db, { name: 'Dairy Direct' });

  capture({ supplierId: other });

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM purchases').get().n, 2);
  assert.equal(stockLevel(db, productId), 40);
  db.close();
});

test('a second delivery on a new invoice number from the same supplier is accepted', () => {
  const { db, productId, capture } = shop();
  capture();

  capture({ invoiceNumber: 'INV-1001-B' });

  assert.equal(stockLevel(db, productId), 40);
  db.close();
});

test('the capture screen shows the message, keeps what was typed, and receives nothing twice', async () => {
  const { db, productId, capture } = shop();
  capture();
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Mandla', pin: '5937' }),
      redirect: 'manual',
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];

    const response = await fetch(`${base}/purchases`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({
        supplier_name: 'acme bakery',
        invoice_number: 'inv-1001',
        date: '2026-12-21',
        product_id_0: String(productId),
        qty_packs_0: '2',
        pack_size_0: '10',
        cost_per_pack_0: '165.00',
      }),
      redirect: 'manual',
    });
    const html = await response.text();

    assert.equal(response.status, 400);
    assert.match(html, /already captured/);
    assert.match(html, /value="inv-1001"/, 'what was typed is still there');
    assert.equal(stockLevel(db, productId), 20);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM suppliers').get().n, 1, 'no second supplier page was made');
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});
