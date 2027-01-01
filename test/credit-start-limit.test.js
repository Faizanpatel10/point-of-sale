import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { resetLoginThrottle } from '../src/lib/login-throttle.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, recordCharge, deactivateCustomer, customerBalance } from '../src/lib/credit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const MANAGER = { manager_name: 'Imran', manager_pin: '5937' };

// An account that does not exist yet, or one that was taken off the book, used
// to open with no ceiling at all. It now opens at R0, the same as an account a
// cashier opens on the credit page; a manager's say-so decides what it becomes.
function shop() {
  resetLoginThrottle();
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  const manager = createUser(db, { name: 'Imran', pin: '5937', role: 'manager' });
  openShift(db, { userId: cashier, openingFloatCents: 0 });
  return { db, cashier, manager };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await post(base, '/login', { name: 'Suraya', pin: '3691' }, '');
  return { server, base, cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] };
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
const sellOnCredit = async (base, cookie, rands, name, extra = {}) => {
  await post(base, '/till/enter', { entry: rands }, cookie);
  return post(base, '/till/pay', { method: 'CREDIT', customer_name: name, ...extra }, cookie);
};

test('a new account opened at the till starts at R0, and the manager who approved it is on the record', async () => {
  const { db, manager } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await sellOnCredit(base, cookie, '50', 'Lerato', MANAGER);
    assert.equal(response.status, 302);

    assert.deepEqual(rows(db, "SELECT credit_limit_cents, active FROM customers WHERE name = 'Lerato'"), [{ credit_limit_cents: 0, active: 1 }]);
    const lerato = db.prepare("SELECT id FROM customers WHERE name = 'Lerato'").get().id;
    assert.equal(customerBalance(db, lerato), 5000);

    const audit = rows(db, "SELECT user_id, after FROM audit_log WHERE action = 'CREDIT_NEW_ACCOUNT'");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].user_id, manager);
    assert.equal(JSON.parse(audit[0].after).limit_cents, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('the new account gives no more credit without a manager until one sets a limit', async () => {
  const { db, manager } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await sellOnCredit(base, cookie, '50', 'Lerato', MANAGER);
    const lerato = db.prepare("SELECT id FROM customers WHERE name = 'Lerato'").get().id;

    const refused = await sellOnCredit(base, cookie, '10', 'Lerato');
    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 1);

    // A manager sets a limit through the normal screen, and that is audited.
    const managerSession = await post(base, '/login', { name: 'Imran', pin: '5937' }, '');
    const managerCookie = (managerSession.headers.get('set-cookie') ?? '').split(';')[0];
    await post(base, `/credit/${lerato}/limit`, { credit_limit: '200.00' }, managerCookie);
    assert.equal(rows(db, 'SELECT credit_limit_cents FROM customers WHERE id = ?', lerato)[0].credit_limit_cents, 20000);
    assert.equal(rows(db, "SELECT user_id FROM audit_log WHERE action = 'CREDIT_LIMIT'")[0].user_id, manager);

    const allowed = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Lerato' }, cookie);
    assert.equal(allowed.status, 302);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 2);
    assert.equal(customerBalance(db, lerato), 6000);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager can still let one more sale through past the limit, and that is recorded', async () => {
  const { db, manager } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await sellOnCredit(base, cookie, '50', 'Lerato', MANAGER);
    const exception = await sellOnCredit(base, cookie, '10', 'Lerato', MANAGER);

    assert.equal(exception.status, 302);
    const audit = rows(db, "SELECT user_id, after FROM audit_log WHERE action = 'CREDIT_OVER_LIMIT'");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].user_id, manager);
    assert.equal(JSON.parse(audit[0].after).limit_cents, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer taken off the book comes back at R0, with their history and balance kept', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567', creditLimitCents: 50000 });
  recordCharge(db, { customerId: thandi, amountCents: 1500, userId: cashier });
  db.prepare("INSERT INTO customer_ledger (customer_id, type, amount_cents, balance_after_cents, datetime, user_id) VALUES (?, 'PAYMENT', -1500, 0, ?, ?)").run(thandi, new Date().toISOString(), cashier);
  deactivateCustomer(db, thandi);
  const ledgerBefore = rows(db, 'SELECT id, type, amount_cents FROM customer_ledger WHERE customer_id = ?', thandi);
  const { server, base, cookie } = await startApp(db);

  try {
    const refused = await sellOnCredit(base, cookie, '50', 'Thandi');
    assert.equal(refused.status, 400, 'a manager is needed to bring them back');

    // The goods are still on the sale after the refusal.
    const response = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi', ...MANAGER }, cookie);
    assert.equal(response.status, 302);
    assert.deepEqual(rows(db, 'SELECT id, credit_limit_cents, active FROM customers WHERE name = ?', 'Thandi'), [
      { id: thandi, credit_limit_cents: 0, active: 1 },
    ]);
    assert.deepEqual(rows(db, 'SELECT id, type, amount_cents FROM customer_ledger WHERE customer_id = ? ORDER BY id LIMIT 2', thandi), ledgerBefore);
    assert.equal(customerBalance(db, thandi), 5000);
  } finally {
    await stopApp(server, db);
  }
});

test('an account that is already on the book keeps the limit it has', async () => {
  const { db } = shop();
  const capped = findOrCreateCustomer(db, { name: 'Capped', creditLimitCents: 20000 });
  const open = findOrCreateCustomer(db, { name: 'Open', creditLimitCents: null });
  const { server, base, cookie } = await startApp(db);

  try {
    assert.equal((await sellOnCredit(base, cookie, '50', 'Capped')).status, 302);
    assert.equal((await sellOnCredit(base, cookie, '50', 'Open')).status, 302);

    assert.equal(rows(db, 'SELECT credit_limit_cents FROM customers WHERE id = ?', capped)[0].credit_limit_cents, 20000);
    assert.equal(rows(db, 'SELECT credit_limit_cents FROM customers WHERE id = ?', open)[0].credit_limit_cents, null);
  } finally {
    await stopApp(server, db);
  }
});

test('putting a removed customer back with no limit given starts them at R0, not with no ceiling', () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 50000 });
  deactivateCustomer(db, thandi);

  findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(rows(db, 'SELECT credit_limit_cents FROM customers WHERE id = ?', thandi)[0].credit_limit_cents, 0);
  db.close();
});
