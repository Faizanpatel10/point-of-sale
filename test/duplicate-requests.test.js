import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { receiveStock, stockLevel } from '../src/lib/stock.js';
import { createUser } from '../src/lib/users.js';
import { resetLoginThrottle } from '../src/lib/login-throttle.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, recordCharge } from '../src/lib/credit.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const MANAGER = { manager_name: 'Mo', manager_pin: '9371' };

// The browser guard stops a hurried double tap, but a slow screen, a retry, or
// a second browser can still put the same request in front of the server twice
// within a moment. Money must move once.
function shop() {
  resetLoginThrottle();
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  const manager = createUser(db, { name: 'Mo', pin: '9371', role: 'manager' });
  const productId = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1000, cost_cents: 500 });
  addBarcode(db, productId, '6001');
  const caseId = createProduct(db, { name: 'Case of bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 10000 });
  db.prepare('UPDATE products SET parent_product_id = ?, units_per_parent = 10 WHERE id = ?').run(caseId, productId);
  receiveStock(db, { productId, qty: 100, reason: 'seed', userId: manager });
  receiveStock(db, { productId: caseId, qty: 100, reason: 'seed', userId: manager });
  const ann = findOrCreateCustomer(db, { name: 'Ann', creditLimitCents: null });
  recordCharge(db, { customerId: ann, amountCents: 50000, userId: manager });
  openShift(db, { userId: cashier, openingFloatCents: 10000 });
  const bread = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  const saleId = completeSale(db, { cart: addLine([], bread, 3), payments: [{ method: 'CASH', amount_cents: 3000 }], userId: cashier });
  return { db, cashier, manager, productId, ann, saleId };
}

async function startApp(db, options) {
  const server = createApp(db, options).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = {};
  for (const [key, name, pin] of [['cashier', 'Suraya', '3691'], ['manager', 'Mo', '9371']]) {
    const login = await post(base, '/login', { name, pin }, '');
    cookies[key] = (login.headers.get('set-cookie') ?? '').split(';')[0];
  }
  return { server, base, cookies };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

function post(base, path, fields, cookie) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
}

const twice = (base, path, fields, cookie) => Promise.all([post(base, path, fields, cookie), post(base, path, fields, cookie)]);
const count = (db, sql, ...args) => db.prepare(sql).get(...args).n;

test('a credit payment arriving twice is taken once, and both answers go to the same page', async () => {
  const { db, ann } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    const [first, second] = await twice(base, `/credit/${ann}/payment`, { amount: '10.00' }, cookies.cashier);

    assert.equal(count(db, "SELECT COUNT(*) AS n FROM customer_ledger WHERE type = 'PAYMENT'"), 1);
    assert.equal(first.status, 302);
    assert.equal(second.status, 302, 'the screen the second tap lands on is the success page, not an error');
    assert.equal(second.headers.get('location'), first.headers.get('location'));
  } finally {
    await stopApp(server, db);
  }
});

test('a manager charge, stock received, written off and an opened pack are each recorded once', async () => {
  const { db, ann, productId } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    await twice(base, `/credit/${ann}/charge`, { amount: '10.00' }, cookies.manager);
    await twice(base, `/stock/${productId}`, { kind: 'receive', qty: '5', reason: 'delivery' }, cookies.manager);
    await twice(base, `/stock/${productId}`, { kind: 'waste', qty: '2', reason: 'dropped' }, cookies.manager);
    await twice(base, `/stock/${productId}`, { kind: 'break_pack', qty: '1' }, cookies.manager);

    assert.equal(count(db, "SELECT COUNT(*) AS n FROM customer_ledger WHERE type = 'CHARGE' AND sale_id IS NULL") - 1, 1);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM stock_movements WHERE reason = 'delivery'"), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM stock_movements WHERE reason = 'dropped'"), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM stock_movements WHERE type = 'BREAK_PACK' AND qty_change > 0"), 1);
    assert.equal(stockLevel(db, productId), 100 - 3 + 5 - 2 + 10);
  } finally {
    await stopApp(server, db);
  }
});

test('a cash drop arriving twice puts one amount in the safe', async () => {
  const { db } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    await twice(base, '/shift/drop', { amount: '100.00', witness_name: 'Mo', witness_pin: '9371' }, cookies.cashier);

    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM cash_drops'), 1);
  } finally {
    await stopApp(server, db);
  }
});

test('a return arriving twice gives the money back once', async () => {
  const { db, saleId } = shop();
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookies } = await startApp(db);

  try {
    await twice(base, `/sales/${saleId}/return`, { reason: 'wrong', ...MANAGER, [`qty_${lineId}`]: '1' }, cookies.cashier);

    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM refunds'), 1);
    assert.equal(count(db, 'SELECT COALESCE(SUM(qty), 0) AS n FROM refund_items'), 1);
    assert.equal(count(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS n FROM refunds'), 1000);
  } finally {
    await stopApp(server, db);
  }
});

test('a part payment at the till arriving twice is one part payment', async () => {
  const { db } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '50' }, cookies.cashier);
    await twice(base, '/till/pay', { method: 'CARD', amount: '10.00', card_ok: '1' }, cookies.cashier);
    await post(base, '/till/pay', { method: 'CASH', amount: '100' }, cookies.cashier);

    assert.deepEqual(
      db.prepare('SELECT method, amount_cents FROM payments WHERE sale_id = 2 ORDER BY id').all(),
      [
        { method: 'CARD', amount_cents: 1000 },
        { method: 'CASH', amount_cents: 4000 },
      ]
    );
  } finally {
    await stopApp(server, db);
  }
});

test('scanning the same item twice in a row still rings it up twice', async () => {
  const { db } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    await twice(base, '/till/enter', { entry: '6001' }, cookies.cashier);
    const html = await (await fetch(`${base}/till`, { headers: { cookie: cookies.cashier } })).text();

    assert.match(html, /name="qty"[^>]*value="2"|value="2"[^>]*name="qty"/);
  } finally {
    await stopApp(server, db);
  }
});

test('two different payments, or the same one from a different person, are not mistaken for a repeat', async () => {
  const { db, ann } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    await post(base, `/credit/${ann}/payment`, { amount: '10.00' }, cookies.cashier);
    await post(base, `/credit/${ann}/payment`, { amount: '20.00' }, cookies.cashier);
    await post(base, `/credit/${ann}/payment`, { amount: '10.00' }, cookies.manager);

    assert.equal(count(db, "SELECT COUNT(*) AS n FROM customer_ledger WHERE type = 'PAYMENT'"), 3);
  } finally {
    await stopApp(server, db);
  }
});

test('the same payment made again after the moment has passed is a new payment', async () => {
  const { db, ann } = shop();
  const { server, base, cookies } = await startApp(db, { duplicateWindowMs: 50 });

  try {
    await post(base, `/credit/${ann}/payment`, { amount: '10.00' }, cookies.cashier);
    await new Promise((resolve) => setTimeout(resolve, 120));
    await post(base, `/credit/${ann}/payment`, { amount: '10.00' }, cookies.cashier);

    assert.equal(count(db, "SELECT COUNT(*) AS n FROM customer_ledger WHERE type = 'PAYMENT'"), 2);
  } finally {
    await stopApp(server, db);
  }
});

test('a request that was refused is not remembered, so the same one can be tried again', async () => {
  const { db, productId } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    const [first, second] = [
      await post(base, `/stock/${productId}`, { kind: 'receive', qty: 'abc', reason: 'x' }, cookies.manager),
      await post(base, `/stock/${productId}`, { kind: 'receive', qty: 'abc', reason: 'x' }, cookies.manager),
    ];

    assert.equal(first.status, 400);
    assert.equal(second.status, 400, 'the second is looked at on its merits, not waved through');
  } finally {
    await stopApp(server, db);
  }
});

test('two separate R20 sales paid in the same way, one straight after the other, are both completed', async () => {
  const { db } = shop();
  const { server, base, cookies } = await startApp(db);

  try {
    for (let sale = 0; sale < 2; sale += 1) {
      await post(base, '/till/enter', { entry: '20' }, cookies.cashier);
      await post(base, '/till/pay', { method: 'CASH', amount: '20' }, cookies.cashier);
    }

    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM sales') - 1, 2);
  } finally {
    await stopApp(server, db);
  }
});
