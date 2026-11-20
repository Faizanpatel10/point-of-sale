import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, setCustomerDetails } from '../src/lib/credit.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  return { db, owner, bread };
}

async function startApp(db, name, pin) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await post(base, '/login', { name, pin }, '');
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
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

const badPhone = (error) => isRefusal(error, 'BAD_PHONE');

test('a customer phone is digits, spaces, dashes and a leading plus', () => {
  const { db } = shop();

  for (const phone of ['call me', '<b>082</b>', '12345678', '0821234567x', '+'.repeat(10)]) {
    assert.throws(() => findOrCreateCustomer(db, { name: `Bad ${phone}`, phone }), badPhone, phone);
  }
  for (const phone of ['0821234567', '082 123 4567', '+27 82 123-4567', '+263 77 123 4567']) {
    assert.ok(findOrCreateCustomer(db, { name: `Good ${phone}`, phone }), phone);
  }
  db.close();
});

test('a phone saved before the check existed does not block other edits', () => {
  const { db, owner } = shop();
  const id = findOrCreateCustomer(db, { name: 'Thandi' });
  db.prepare("UPDATE customers SET phone = 'ask at the spaza' WHERE id = ?").run(id);

  setCustomerDetails(db, id, { phone: 'ask at the spaza', address: null, creditLimitCents: 50000, userId: owner });
  assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(id).credit_limit_cents, 50000);

  assert.throws(
    () => setCustomerDetails(db, id, { phone: 'still not a number', address: null, creditLimitCents: 50000, userId: owner }),
    badPhone
  );
  db.close();
});

// A renamed debtor, or a changed number, is how a debt gets lost. The log
// says who changed what, but never holds the phone or address themselves.
test('changing a customer name, phone or address is written to the audit log without the details', () => {
  const { db, owner } = shop();
  const id = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821111111', address: '12 Main Road' });

  setCustomerDetails(db, id, { name: 'Thandi', phone: '0821111111', address: '12 Main Road', creditLimitCents: null, userId: owner });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'CUSTOMER_DETAILS'").get().n, 0, 'nothing changed');

  setCustomerDetails(db, id, { name: 'Thandi Nkosi', phone: '0822222222', address: '12 Main Road', creditLimitCents: null, userId: owner });
  const row = db.prepare("SELECT user_id, entity_id, before, after FROM audit_log WHERE action = 'CUSTOMER_DETAILS'").get();
  assert.equal(row.user_id, owner);
  assert.equal(row.entity_id, id);
  assert.deepEqual(JSON.parse(row.before), { name: 'Thandi' });
  assert.deepEqual(JSON.parse(row.after), { name: 'Thandi Nkosi', changed: ['name', 'phone'] });
  assert.ok(!(row.before + row.after).includes('082'), 'no phone number in the log');
  db.close();
});

test('the credit screens refuse a bad phone and keep the old one', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821111111' });
  const { server, base, cookie } = await startApp(db, 'Ayesha', '1234');

  try {
    const added = await post(base, '/credit', { name: 'Sipho', phone: 'no phone' }, cookie);
    assert.equal(added.status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE name = 'Sipho'").get().n, 0);

    const edited = await post(base, `/credit/${thandi}/details`, { name: 'Thandi', phone: 'gone', address: '' }, cookie);
    assert.equal(edited.status, 400);
    assert.equal(db.prepare('SELECT phone FROM customers WHERE id = ?').get(thandi).phone, '0821111111');
  } finally {
    await stopApp(server, db);
  }
});

test('the till refuses a credit sale with a bad phone before taking it', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    const response = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Sipho', customer_phone: 'later' }, cookie);
    assert.equal(response.status, 400);
    assert.ok((await response.text()).includes('name="customer_phone"'), 'asked again, in place');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('the audit log shows a customer details change', async () => {
  const { db, owner } = shop();
  const id = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821111111' });
  setCustomerDetails(db, id, { name: 'Thandi Nkosi', phone: '0821111111', address: null, creditLimitCents: null, userId: owner });
  const { server, base, cookie } = await startApp(db, 'Ayesha', '1234');

  try {
    const html = await (await fetch(`${base}/audit`, { headers: { cookie } })).text();
    assert.ok(html.includes('Customer details changed'));
    assert.ok(html.includes('Thandi Nkosi'));
    assert.ok(!html.includes('audit.CUSTOMER_DETAILS'), 'the label is translated');
  } finally {
    await stopApp(server, db);
  }
});
