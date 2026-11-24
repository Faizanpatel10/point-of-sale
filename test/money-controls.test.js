import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser, verifyManager } from '../src/lib/users.js';
import { resetLoginThrottle } from '../src/lib/login-throttle.js';
import { openShift, closeShift, currentOpenShift, expectedCash, whoDidWhat } from '../src/lib/shifts.js';
import { findOrCreateCustomer, recordCharge, customerBalance, deactivateCustomer } from '../src/lib/credit.js';
import { completeSale, voidSale } from '../src/lib/sales.js';
import { returnSale } from '../src/lib/returns.js';
import { receiptText } from '../src/lib/receipt.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// Each test below is a way money left a till with nobody's name on it. They
// are run as a cashier, because the cashier is the one the controls are for.
function shop() {
  resetLoginThrottle();
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cooldrink = createProduct(db, { name: 'Cooldrink', sell_by: 'EACH', vat_code: 'ZER', price_cents: 3000 });
  addBarcode(db, cooldrink, '6001234500001');
  const cashier = createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  const manager = createUser(db, { name: 'Imran', pin: '5937', role: 'manager' });
  openShift(db, { userId: cashier, openingFloatCents: 50000 });
  return { db, cooldrink, cashier, manager };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await post(base, '/login', { name: 'Suraya', pin: '3691' }, '');
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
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

const rows = (db, sql, ...args) => db.prepare(sql).all(...args);

test('a line cannot be taken off once what is paid would be more than what is left', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '500' }, cookie);
    await post(base, '/till/enter', { entry: '1' }, cookie);
    await post(base, '/till/pay', { method: 'EFT', amount: '500' }, cookie);

    const taken = await post(base, '/till/line/0', { qty: '0' }, cookie);
    const removed = await post(base, '/till/line/0/remove', {}, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '1' }, cookie);

    assert.equal(taken.status, 400);
    assert.equal(removed.status, 400);
    assert.deepEqual(rows(db, 'SELECT total_cents FROM sales'), [{ total_cents: 50100 }]);
    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments ORDER BY id'), [
      { method: 'EFT', amount_cents: 50000 },
      { method: 'CASH', amount_cents: 100 },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('a sale with a payment of nothing or less is refused in the database layer', () => {
  const { db, cashier } = shop();
  const cart = [{ product_id: null, description: 'Item', sell_by: 'EACH', qty: 1, unit_price_cents: 100, vat_code: 'ZER', line_total_cents: 100 }];

  assert.throws(() =>
    completeSale(db, {
      cart,
      payments: [{ method: 'EFT', amount_cents: 50000 }, { method: 'CASH', amount_cents: -49900 }],
      userId: cashier,
    })
  );
  assert.throws(() =>
    completeSale(db, {
      cart,
      payments: [{ method: 'CASH', amount_cents: 200 }],
      adjustments: [{ type: 'DISCOUNT', amount_cents: -100, reason: 'x', authorised_by: cashier }],
      userId: cashier,
    })
  );
  assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
  db.close();
});

test('the database itself refuses a payment of nothing or less', () => {
  const { db, cashier } = shop();
  db.prepare("INSERT INTO sales (sale_number, user_id, datetime, total_cents, status) VALUES ('0001', ?, '2026-01-01T00:00:00Z', 100, 'COMPLETE')").run(cashier);
  const pay = db.prepare("INSERT INTO payments (sale_id, method, amount_cents) VALUES (1, 'CASH', ?)");
  const adjust = db.prepare('INSERT INTO adjustments (sale_id, type, amount_cents, authorised_by) VALUES (1, ?, ?, ?)');

  assert.throws(() => pay.run(-100), /payments/);
  assert.throws(() => pay.run(0), /payments/);
  assert.throws(() => adjust.run('DISCOUNT', -100, cashier), /adjustments/);
  assert.throws(() => adjust.run('GIVEAWAY', 0, cashier), /adjustments/);
  adjust.run('ROUNDING', -2, cashier);
  db.close();
});

test('money paid against an account is cash the drawer is expected to hold', async () => {
  const { db, cashier } = shop();
  const thabo = findOrCreateCustomer(db, { name: 'Thabo' });
  recordCharge(db, { customerId: thabo, amountCents: 20000, userId: cashier });
  const { server, base, cookie } = await startApp(db);
  try {
    const paid = await post(base, `/credit/${thabo}/payment`, { amount: '150' }, cookie);
    assert.equal(paid.status, 302);

    const closed = closeShift(db, { countedCashCents: 65000, countedCardCents: 0, userId: cashier });
    assert.equal(closed.expected_cash_cents, 65000);
    assert.equal(closed.variance_cents, 0);
  } finally {
    await stopApp(server, db);
  }
});

const MANAGER = { manager_name: 'Imran', manager_pin: '5937' };

const itemLine = (cents) => ({ product_id: null, description: 'Item', sell_by: 'EACH', qty: 1, unit_price_cents: cents, vat_code: 'ZER', line_total_cents: cents });

test('a sale that has had goods returned cannot then be voided', () => {
  const { db, cashier, manager } = shop();
  const saleId = completeSale(db, { cart: [itemLine(10000)], payments: [{ method: 'CASH', amount_cents: 10000 }], userId: cashier });
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  returnSale(db, { saleId, items: [{ saleItemId: lineId, qty: 1 }], reason: 'back', userId: manager });

  assert.equal(voidSale(db, { saleId, reason: 'mistake', userId: manager }), false);
  assert.equal(db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
  db.close();
});

test('a return on a sale paid part on credit takes the credit part off the account, not out of the drawer', () => {
  const { db, cashier, manager } = shop();
  const naledi = findOrCreateCustomer(db, { name: 'Naledi' });
  const saleId = completeSale(db, {
    cart: [itemLine(6000), itemLine(4000)],
    payments: [
      { method: 'CREDIT', amount_cents: 6000, customer_name: 'Naledi' },
      { method: 'CASH', amount_cents: 4000 },
    ],
    userId: cashier,
  });
  const [first, second] = db.prepare('SELECT id FROM sale_items WHERE sale_id = ? ORDER BY id').all(saleId);

  returnSale(db, { saleId, items: [{ saleItemId: first.id, qty: 1 }], reason: 'back', userId: manager });
  assert.equal(customerBalance(db, naledi), 2400);
  returnSale(db, { saleId, items: [{ saleItemId: second.id, qty: 1 }], reason: 'back', userId: manager });
  assert.equal(customerBalance(db, naledi), 0);

  assert.deepEqual(rows(db, 'SELECT method, SUM(amount_cents) AS cents FROM refunds GROUP BY method ORDER BY method'), [
    { method: 'CASH', cents: 4000 },
    { method: 'CREDIT', cents: 6000 },
  ]);
  const open = currentOpenShift(db);
  assert.equal(expectedCash(db, { from: open.opened_at, to: new Date().toISOString(), openingFloatCents: 50000 }), 50000);
  const imran = whoDidWhat(db, { from: open.opened_at, to: new Date().toISOString() }).find((row) => row.name === 'Imran');
  assert.equal(imran.returns, 2);
  assert.equal(imran.return_cents, 10000);
  db.close();
});

test('credit under a name not in the book needs a manager', async () => {
  const { db, manager } = shop();
  findOrCreateCustomer(db, { name: 'Lerato', creditLimitCents: 1000 });
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '500' }, cookie);
    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Lerato M' }, cookie);
    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.equal(rows(db, "SELECT * FROM customers WHERE name = 'Lerato M'").length, 0);

    const allowed = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Lerato M', ...MANAGER }, cookie);
    assert.equal(allowed.status, 302);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 1);
    const audit = rows(db, "SELECT user_id, after FROM audit_log WHERE action = 'CREDIT_NEW_ACCOUNT'");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].user_id, manager);
    assert.equal(JSON.parse(audit[0].after).name, 'Lerato M');
  } finally {
    await stopApp(server, db);
  }
});

test('an account a cashier opens gives no credit until a manager sets a limit', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/credit', { name: 'Sipho', phone: '', address: '', credit_limit: '' }, cookie);
    assert.deepEqual(rows(db, "SELECT credit_limit_cents FROM customers WHERE name = 'Sipho'"), [{ credit_limit_cents: 0 }]);

    await post(base, '/till/enter', { entry: '50' }, cookie);
    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Sipho' }, cookie);
    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier can update a phone number but not rename a customer', async () => {
  const { db } = shop();
  const thabo = findOrCreateCustomer(db, { name: 'Thabo' });
  const { server, base, cookie } = await startApp(db);
  try {
    const renamed = await post(base, `/credit/${thabo}/details`, { name: 'Somebody Else', phone: '', address: '' }, cookie);
    const phoned = await post(base, `/credit/${thabo}/details`, { name: 'Thabo', phone: '0821234567', address: '' }, cookie);

    assert.equal(renamed.status, 403);
    assert.equal(phoned.status, 302);
    assert.deepEqual(rows(db, 'SELECT name, phone FROM customers WHERE id = ?', thabo), [{ name: 'Thabo', phone: '0821234567' }]);
  } finally {
    await stopApp(server, db);
  }
});

test('deleting a customer removes their phone and address, and a new one of that name starts blank', () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567', address: '12 Main Road' });
  deactivateCustomer(db, thandi);
  assert.deepEqual(rows(db, 'SELECT phone, address FROM customers WHERE id = ?', thandi), [{ phone: null, address: null }]);

  findOrCreateCustomer(db, { name: 'Thandi' });
  assert.deepEqual(rows(db, 'SELECT phone, address, active FROM customers WHERE id = ?', thandi), [{ phone: null, address: null, active: 1 }]);
  db.close();
});

test('a removed customer cannot be charged on credit or revived with their old limit by a cashier', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 50000 });
  deactivateCustomer(db, thandi);
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '50' }, cookie);
    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);
    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.equal(rows(db, 'SELECT active FROM customers WHERE id = ?', thandi)[0].active, 0);

    // Even if the cashier adds the name on /credit, the old R500 limit must not come back.
    await post(base, '/credit', { name: 'Thandi', phone: '', address: '', credit_limit: '' }, cookie);
    assert.equal(rows(db, 'SELECT credit_limit_cents FROM customers WHERE id = ?', thandi)[0].credit_limit_cents, 0);

    // So credit at the till still needs a manager.
    const stillRefused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);
    assert.equal(stillRefused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('printer control codes typed into names never reach the receipt', () => {
  const sneaky = 'Bread\u001bp\u0000\u0019\u00fa\nTOTAL R0.00\u007f';
  const text = receiptText({
    shopName: `Shop${sneaky}`,
    shopAddress: `Road${sneaky}`,
    saleNumber: '0001',
    datetime: '2026-01-01T10:00:00.000Z',
    status: 'VOID',
    voidReason: `oops${sneaky}`,
    cashier: `Suraya${sneaky}`,
    totalCents: 100,
    lines: [{ description: sneaky, sell_by: 'EACH', qty: 1, unit_price_cents: 100, line_total_cents: 100 }],
    payments: [{ method: 'CASH', amount_cents: 100 }],
    adjustments: [],
  });

  const controls = [...text].filter((ch) => ch !== '\n' && (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f));
  assert.deepEqual(controls, []);
  const totalLines = text.split('\n').filter((line) => line.startsWith('TOTAL'));
  assert.equal(totalLines.length, 1, 'only the real total starts a line');
});

test('no money is taken while no shift is open, so every sale lands in a cash-up', async () => {
  const { db, cashier } = shop();
  closeShift(db, { countedCashCents: 50000, countedCardCents: 0, userId: cashier });
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '75' }, cookie);
    const paid = await post(base, '/till/pay', { method: 'CASH', amount: '75' }, cookie);
    const adjusted = await post(base, '/till/adjust', { type: 'GIVEAWAY', amount: '75', reason: 'x', ...MANAGER }, cookie);

    assert.equal(paid.status, 400);
    assert.ok((await paid.text()).includes('href="/shift/open"'));
    assert.equal(adjusted.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);

    openShift(db, { userId: cashier, openingFloatCents: 0 });
    const later = await post(base, '/till/pay', { method: 'CASH', amount: '75' }, cookie);
    assert.equal(later.status, 302, 'the goods were still on the till');
    assert.equal(rows(db, 'SELECT * FROM sales').length, 1);
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong manager PIN is on the audit log against that manager, without the PIN', () => {
  const { db, manager } = shop();
  assert.equal(verifyManager(db, 'imran', '1111'), null);
  assert.equal(verifyManager(db, 'Nobody', '1111'), null);
  assert.equal(verifyManager(db, 'Imran', '5937'), manager);

  const tries = rows(db, "SELECT user_id, after FROM audit_log WHERE action = 'MANAGER_PIN_WRONG'");
  assert.equal(tries.length, 1);
  assert.equal(tries[0].user_id, manager);
  assert.equal(tries[0].after.includes('1111'), false);
  db.close();
});

test('the void screen says a returned sale cannot be voided', async () => {
  const { db, cashier, manager } = shop();
  const saleId = completeSale(db, { cart: [itemLine(10000)], payments: [{ method: 'CASH', amount_cents: 10000 }], userId: cashier });
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  returnSale(db, { saleId, items: [{ saleItemId: lineId, qty: 1 }], reason: 'back', userId: manager });
  const { server, base, cookie } = await startApp(db);
  try {
    const refused = await post(base, `/sales/${saleId}/void`, { reason: 'mistake', ...MANAGER }, cookie);
    assert.equal(refused.status, 400);
    assert.ok((await refused.text()).includes('already been returned'));
  } finally {
    await stopApp(server, db);
  }
});

test('taking goods off through the quantity box is noted like the remove button', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '6001234500001' }, cookie);
    await post(base, '/till/line/0', { qty: '3' }, cookie);
    await post(base, '/till/line/0', { qty: '1' }, cookie);
    await post(base, '/till/line/0', { qty: '0' }, cookie);

    const removed = rows(db, "SELECT after FROM audit_log WHERE action = 'LINE_REMOVED' ORDER BY id").map((row) => JSON.parse(row.after));
    assert.deepEqual(removed, [
      { description: 'Cooldrink', qty: 2, line_total_cents: 6000 },
      { description: 'Cooldrink', qty: 1, line_total_cents: 3000 },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('small discounts on one sale add up to the manager threshold', async () => {
  const { db, manager } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '100' }, cookie);
    const first = await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '19.99', reason: 'regular' }, cookie);
    const second = await post(base, '/till/adjust', { type: 'GIVEAWAY', amount: '0.01', reason: 'regular' }, cookie);
    const rounding = await post(base, '/till/adjust', { type: 'ROUNDING', amount: '0.01' }, cookie);
    const allowed = await post(base, '/till/adjust', { type: 'GIVEAWAY', amount: '0.01', reason: 'regular', ...MANAGER }, cookie);

    assert.equal(first.status, 302);
    assert.equal(second.status, 401);
    assert.equal(rounding.status, 401);
    assert.equal(allowed.status, 302);
    await post(base, '/till/pay', { method: 'CASH', amount: '80' }, cookie);
    assert.deepEqual(
      rows(db, "SELECT type, amount_cents, authorised_by FROM adjustments WHERE type != 'ROUNDING' ORDER BY id"),
      [
        { type: 'DISCOUNT', amount_cents: 1999, authorised_by: 1 },
        { type: 'GIVEAWAY', amount_cents: 1, authorised_by: manager },
      ]
    );
  } finally {
    await stopApp(server, db);
  }
});

test('a price cut and a discount on one sale share the manager threshold', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '6001234500001' }, cookie);
    const cut = await post(base, '/till/line/0/price', { price: '11' }, cookie);
    const discount = await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '1', reason: 'regular' }, cookie);

    assert.equal(cut.status, 302);
    assert.equal(discount.status, 401);
  } finally {
    await stopApp(server, db);
  }
});

test('raising the quantity on a cut-price line cannot carry the cut past the threshold', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '6001234500001' }, cookie);
    await post(base, '/till/line/0/price', { price: '11' }, cookie);
    const raised = await post(base, '/till/line/0', { qty: '100' }, cookie);
    await post(base, '/till/enter', { entry: '6001234500001' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '41' }, cookie);

    assert.equal(raised.status, 400);
    assert.deepEqual(rows(db, 'SELECT qty, unit_price_cents FROM sale_items ORDER BY id'), [
      { qty: 1, unit_price_cents: 1100 },
      { qty: 1, unit_price_cents: 3000 },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager-approved price cut is asked again when the quantity goes up', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  try {
    await post(base, '/till/enter', { entry: '6001234500001' }, cookie);
    const cut = await post(base, '/till/line/0/price', { price: '5', ...MANAGER }, cookie);
    const raised = await post(base, '/till/line/0', { qty: '10' }, cookie);

    assert.equal(cut.status, 302);
    assert.equal(raised.status, 400);
  } finally {
    await stopApp(server, db);
  }
});
