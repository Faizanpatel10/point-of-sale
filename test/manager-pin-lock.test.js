import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser, verifyManager, managerLocked } from '../src/lib/users.js';
import { resetLoginThrottle } from '../src/lib/login-throttle.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { findOrCreateCustomer } from '../src/lib/credit.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const LOCKED = 'Too many wrong PINs for that manager';

// The manager PIN guards voids, returns, discounts, price cuts, credit past
// the limit and cash drops. Without a limit, a cashier could try all 10,000
// four-digit PINs from the void form in minutes.
function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1357', role: 'cashier' });
  createUser(db, { name: 'Mo', pin: '9182', role: 'manager' });
  createUser(db, { name: 'Nomsa', pin: '2648', role: 'manager' });
  const hamper = { name: 'Hamper', sell_by: 'EACH', vat_code: 'STD', price_cents: 10000 };
  hamper.id = createProduct(db, hamper);
  addBarcode(db, hamper.id, '6002222222222');
  return { db, cashier, hamper };
}

const sold = ({ db, cashier, hamper }) =>
  completeSale(db, {
    cart: addLine([], hamper, 1),
    payments: [{ method: 'CASH', amount_cents: 10000 }],
    adjustments: [],
    userId: cashier,
  });

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const signIn = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1357' }),
    redirect: 'manual',
  });
  const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0];
  const post = (path, fields) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  return { server, post };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

// Five wrong PINs for Mo, then the right one. The right one must be refused
// and the page must say why, or the manager stands there retyping a PIN that
// was correct all along.
async function lockedOut(post, path, fields, nameField = 'manager_name', pinField = 'manager_pin') {
  for (let i = 0; i < 5; i++) await post(path, { ...fields, [nameField]: 'Mo', [pinField]: '0000' });
  const response = await post(path, { ...fields, [nameField]: 'Mo', [pinField]: '9182' });
  return { status: response.status, html: await response.text() };
}

test('five wrong PINs lock that manager, and only that manager', () => {
  resetLoginThrottle();
  const { db } = shop();

  for (let i = 0; i < 5; i++) assert.equal(verifyManager(db, 'Mo', '0000'), null);

  assert.equal(managerLocked('Mo'), true);
  assert.equal(managerLocked(' mo '), true, 'the name is matched the way sign-in matches it');
  assert.equal(verifyManager(db, 'Mo', '9182'), null, 'the right PIN is refused while locked');
  assert.equal(managerLocked('Nomsa'), false);
  assert.notEqual(verifyManager(db, 'Nomsa', '2648'), null, 'another manager can still authorise');
  db.close();
});

test('a right PIN clears the wrong tries before it', () => {
  resetLoginThrottle();
  const { db } = shop();

  for (let i = 0; i < 4; i++) verifyManager(db, 'Mo', '0000');
  assert.notEqual(verifyManager(db, 'Mo', '9182'), null);
  for (let i = 0; i < 4; i++) verifyManager(db, 'Mo', '0000');

  assert.equal(managerLocked('Mo'), false);
  db.close();
});

test('voiding a sale stops after five wrong manager PINs and says why', async () => {
  const fixture = shop();
  const saleId = sold(fixture);
  const { server, post } = await startApp(fixture.db);

  try {
    const { status, html } = await lockedOut(post, `/sales/${saleId}/void`, { reason: 'Wrong customer' });
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
    assert.equal(fixture.db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a return stops after five wrong manager PINs and says why', async () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
  const saleId = sold(fixture);
  const line = fixture.db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId);
  const { server, post } = await startApp(fixture.db);

  try {
    const { status, html } = await lockedOut(post, `/sales/${saleId}/return`, {
      reason: 'Damaged',
      [`qty_${line.id}`]: '1',
    });
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 0);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a discount over the threshold stops after five wrong manager PINs and says why', async () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
  const { server, post } = await startApp(fixture.db);

  try {
    await post('/till/enter', { entry: '6002222222222' });
    const { status, html } = await lockedOut(post, '/till/adjust', {
      type: 'DISCOUNT',
      reason: 'Loyal customer',
      amount: '25.00',
    });
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a price cut over the threshold stops after five wrong manager PINs and says why', async () => {
  const fixture = shop();
  const { server, post } = await startApp(fixture.db);

  try {
    await post('/till/enter', { entry: '6002222222222' });
    const { status, html } = await lockedOut(post, '/till/line/0/price', { price: '70.00' });
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('credit past the limit stops after five wrong manager PINs and says why', async () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
  findOrCreateCustomer(fixture.db, { name: 'Thandi', creditLimitCents: 1000 });
  const { server, post } = await startApp(fixture.db);

  try {
    await post('/till/enter', { entry: '6002222222222' });
    const { status, html } = await lockedOut(post, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' });
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a cash drop stops after five wrong witness PINs and says why', async () => {
  const fixture = shop();
  const { server, post } = await startApp(fixture.db);

  try {
    await post('/shift/open', { amount: '500.00' });
    const { status, html } = await lockedOut(post, '/shift/drop', { amount: '200' }, 'witness_name', 'witness_pin');
    assert.equal(status, 401);
    assert.match(html, new RegExp(LOCKED));
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM cash_drops').get().n, 0);
  } finally {
    await stopApp(server, fixture.db);
  }
});
