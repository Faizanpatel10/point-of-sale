import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { changeProductPrice } from '../src/lib/prices.js';
import { findOrCreateCustomer, setCustomerDetails } from '../src/lib/credit.js';
import { openShift, closeShift } from '../src/lib/shifts.js';
import { listAudit } from '../src/lib/audit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, owner, manager, cashier, bread };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('changing a shelf price is on the audit log with both amounts in cents', () => {
  const { db, bread, owner } = shop();

  changeProductPrice(db, bread.id, 1950, owner);
  changeProductPrice(db, bread.id, 1950, owner);

  const log = listAudit(db);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'PRICE');
  assert.equal(log[0].user_id, owner);
  assert.equal(log[0].before.price_cents, 1750);
  assert.equal(log[0].after.price_cents, 1950);
  assert.equal(log[0].after.name, 'Brown bread');
  db.close();
});

test('a discount is on the log; rounding is not', () => {
  const { db, bread, cashier, manager } = shop();

  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1500 }],
    adjustments: [
      { type: 'DISCOUNT', amount_cents: 250, reason: 'Regular', authorised_by: manager },
    ],
    userId: cashier,
  });
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [
      { type: 'ROUNDING', amount_cents: 0, reason: null, authorised_by: cashier },
    ],
    userId: cashier,
  });

  const log = listAudit(db).filter((row) => row.action === 'DISCOUNT' || row.action === 'ROUNDING');
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'DISCOUNT');
  assert.equal(log[0].user_id, manager);
  assert.equal(log[0].after.amount_cents, 250);
  assert.equal(log[0].after.reason, 'Regular');
  db.close();
});

test('changing a credit limit is on the log, in cents', () => {
  const { db, owner } = shop();
  const customerId = findOrCreateCustomer(db, { name: 'Thandi' });

  setCustomerDetails(db, customerId, {
    phone: null,
    address: null,
    creditLimitCents: 100000,
    userId: owner,
  });
  setCustomerDetails(db, customerId, {
    phone: null,
    address: null,
    creditLimitCents: 100000,
    userId: owner,
  });

  const log = listAudit(db);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'CREDIT_LIMIT');
  assert.equal(log[0].user_id, owner);
  assert.equal(log[0].before.credit_limit_cents, null);
  assert.equal(log[0].after.credit_limit_cents, 100000);
  assert.equal(log[0].after.name, 'Thandi');
  db.close();
});

test('cashing up records counted, expected, and the difference', () => {
  const { db, cashier } = shop();
  openShift(db, { userId: cashier, openingFloatCents: 20000 });
  closeShift(db, { countedCashCents: 19250, countedCardCents: 0, userId: cashier });

  const log = listAudit(db);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'CASH_UP');
  assert.equal(log[0].user_id, cashier);
  assert.equal(log[0].after.counted_cash_cents, 19250);
  assert.equal(log[0].after.expected_cash_cents, 20000);
  assert.equal(log[0].after.variance_cents, -750);
  db.close();
});

test('voiding a sale is on the log, and the page reads in words', async () => {
  const { db, cashier, manager, bread } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: cashier,
  });
  changeProductPrice(db, bread.id, 1950, manager);

  const { server, base } = await startApp(db);
  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(
      base,
      `/sales/${saleId}/void`,
      { reason: 'Rang up the wrong customer', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );

    const voided = listAudit(db).find((row) => row.action === 'VOID');
    assert.ok(voided);
    assert.equal(voided.user_id, manager);
    assert.equal(voided.after.reason, 'Rang up the wrong customer');

    const ownerCookie = await signIn(base, 'Ayesha', '1234');
    const page = await fetch(`${base}/audit`, { headers: { cookie: ownerCookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Rang up the wrong customer/);
    assert.match(html, /Brown bread/);
    assert.match(html, /R17\.50/);
    assert.match(html, /R19\.50/);
    assert.equal(html.includes('SqliteError'), false);

    const till = await (await fetch(`${base}/till`, { headers: { cookie: ownerCookie } })).text();
    assert.match(till, /href="\/audit"/);

    const managerCookie = await signIn(base, 'Mo', '9999');
    assert.equal((await fetch(`${base}/audit`, { headers: { cookie: managerCookie } })).status, 200);

    const cashierCookie = await signIn(base, 'Suraya', '1111');
    assert.equal((await fetch(`${base}/audit`, { headers: { cookie: cashierCookie } })).status, 403);
    const cashierTill = await (await fetch(`${base}/till`, { headers: { cookie: cashierCookie } })).text();
    assert.equal(cashierTill.includes('href="/audit"'), false);
  } finally {
    await stopApp(server, db);
  }
});

test('an audit row that cannot be read shows its raw text instead of breaking the log', async () => {
  const { db, bread, owner } = shop();
  db.prepare(
    `INSERT INTO audit_log (datetime, user_id, action, entity, entity_id, before, after)
     VALUES (?, ?, 'PRICE', 'product', ?, ?, ?)`
  ).run(new Date().toISOString(), owner, bread.id, '{"price_cents": 17', '{"price_cents": 1950}');
  changeProductPrice(db, bread.id, 2100, owner);

  const [good, damaged] = listAudit(db);
  assert.equal(good.after.price_cents, 2100);
  assert.equal(damaged.damaged, true);
  assert.equal(damaged.before, '{"price_cents": 17');
  assert.equal(damaged.after, '{"price_cents": 1950}');

  const { server, base } = await startApp(db);
  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const page = await fetch(`${base}/audit`, { headers: { cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('This entry cannot be read. What was written:'));
    assert.ok(html.includes('{&#34;price_cents&#34;: 17'));
    assert.ok(html.includes('R21.00'), 'the readable entries still show');
  } finally {
    await stopApp(server, db);
  }
});

test('the audit log is not open to someone who has not signed in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/audit`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});
