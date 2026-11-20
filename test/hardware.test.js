import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { listHeld } from '../src/lib/held.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function seed(db) {
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  const milk = { name: 'Milk 1L', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2200 };
  milk.id = createProduct(db, milk);
  addBarcode(db, milk.id, '6002222222222');
  return { cashier, bread, milk };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('writes wait for the disk, so a power cut cannot leave a torn page', () => {
  const db = openDatabase(':memory:');
  const mode = db.pragma('synchronous', { simple: true });
  assert.equal(mode, 2, 'FULL is 2; NORMAL would acknowledge a write that never reached the disk');
  db.close();
});

test('a barcode scan is what the wedge types into the till', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  seed(db);
  const { server, base, cookie } = await startApp(db);

  try {
    const scan = await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    assert.equal(scan.status, 302);
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    assert.match(till, /Brown bread/);
    assert.match(till, /id="total"[\s\S]{0,80}?R17\.50/);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

test('the till can hand the printer the ESC/POS bytes for a completed sale', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  seed(db);
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    const saleId = till.match(/\/sales\/(\d+)\/receipt/)?.[1];
    assert.ok(saleId, 'the finished sale offers its receipt');

    const printed = await fetch(`${base}/sales/${saleId}/receipt.escpos`, { headers: { cookie } });
    assert.equal(printed.status, 200);
    assert.match(printed.headers.get('content-type') ?? '', /application\/octet-stream/);
    const bytes = Buffer.from(await printed.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1b, 0x40], 'initialise');
    assert.ok(bytes.includes(Buffer.from('Brown bread')), 'the goods are on the paper');
    assert.deepEqual([...bytes.subarray(-4)], [0x1d, 0x56, 0x42, 0x03], 'partial cut');
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

test('a power cut in the middle of recording a sale leaves nothing behind', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const { cashier, bread } = seed(db);

  db.exec(`
    CREATE TRIGGER cut_power AFTER INSERT ON payments
    BEGIN
      SELECT RAISE(ROLLBACK, 'power cut');
    END
  `);

  assert.throws(
    () =>
      completeSale(db, {
        cart: addLine([], bread, 1),
        payments: [{ method: 'CASH', amount_cents: 1750 }],
        userId: cashier,
      }),
    /power cut/
  );

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sale_items').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n, 0);
  db.close();
});

test('killing the till keeps finished and held sales, and drops the live cart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-power-'));
  const dbPath = join(root, 'data', 'pos.db');

  let db = openDatabase(dbPath);
  migrate(db, MIGRATIONS);
  seed(db);

  const first = await startApp(db);
  try {
    await post(first.base, '/till/enter', { entry: '6001111111111' }, first.cookie);
    await post(first.base, '/till/pay', { method: 'CASH', amount: '17.50' }, first.cookie);

    await post(first.base, '/till/enter', { entry: '6002222222222' }, first.cookie);
    await post(first.base, '/till/hold', {}, first.cookie);

    await post(first.base, '/till/enter', { entry: '6001111111111' }, first.cookie);
    const live = await (await fetch(`${first.base}/till`, { headers: { cookie: first.cookie } })).text();
    assert.match(live, /Brown bread/, 'the live cart is on screen before the cut');
  } finally {
    first.server.close();
    await once(first.server, 'close');
    db.close();
  }

  db = openDatabase(dbPath);
  const second = await startApp(db);
  try {
    assert.equal(db.prepare('SELECT total_cents FROM sales').get().total_cents, 1750);
    assert.equal(listHeld(db).length, 1);
    assert.equal(listHeld(db)[0].cart[0].description, 'Milk 1L');

    const till = await (await fetch(`${second.base}/till`, { headers: { cookie: second.cookie } })).text();
    assert.equal(till.includes('Brown bread'), false, 'an abandoned scan is not a debt');
    assert.match(till, /R0\.00/);

    const more = await (await fetch(`${second.base}/till/more`, { headers: { cookie: second.cookie } })).text();
    assert.match(more, /Milk 1L/);
  } finally {
    second.server.close();
    await once(second.server, 'close');
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
