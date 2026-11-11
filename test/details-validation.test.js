import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { getSetting } from '../src/lib/settings.js';
import { findOrCreateCustomer, setCustomerDetails } from '../src/lib/credit.js';
import { completeSale } from '../src/lib/sales.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  const freezer = createProduct(db, { name: 'Chest freezer', sell_by: 'EACH', vat_code: 'STD', price_cents: 500001 });
  addBarcode(db, freezer, '6003333333333');
  return { db, owner, bread, freezer };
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

// A SARS VAT number is ten digits and starts with 4. One mistyped digit on
// the shop's own number goes onto every tax invoice it prints.
test('the shop VAT number must be blank or ten digits starting with 4', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Ayesha', '1234');
  const details = { shop_name: 'Mad Mo Spaza', shop_address: '12 Main Rd', receipt_paper_mm: '80' };

  try {
    const before = getSetting(db, 'vat_number');
    for (const bad of ['412345678', '41234567890', '5123456789', 'VAT4123456789']) {
      const response = await post(base, '/settings', { ...details, vat_number: bad }, cookie);
      assert.equal(response.status, 400, bad);
      assert.equal(getSetting(db, 'vat_number'), before, 'nothing saved');
    }

    await post(base, '/settings', { ...details, vat_number: '4123456789' }, cookie);
    assert.equal(getSetting(db, 'vat_number'), '4123456789');
    await post(base, '/settings', { ...details, vat_number: '' }, cookie);
    assert.equal(getSetting(db, 'vat_number'), '');
  } finally {
    await stopApp(server, db);
  }
});

test('a customer VAT number on a tax invoice is checked the same way', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    await post(base, '/till/enter', { entry: '6003333333333' }, cookie);
    const response = await post(
      base,
      '/till/invoice',
      { invoice_name: 'Sipho Dlamini', invoice_address: '12 Main Road', invoice_vat_number: '12345' },
      cookie
    );
    assert.equal(response.status, 400);
    const paid = await post(base, '/till/pay', { method: 'CASH', amount: '5000.05' }, cookie);
    assert.equal(paid.status, 400, 'still no invoice details, so no sale');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('completeSale refuses a malformed customer VAT number', () => {
  const { db, owner, freezer } = shop();
  const line = { product_id: freezer, description: 'Chest freezer', sell_by: 'EACH', qty: 1, unit_price_cents: 500001, vat_code: 'STD', line_total_cents: 500001 };

  assert.throws(
    () =>
      completeSale(db, {
        cart: [line],
        payments: [{ method: 'CASH', amount_cents: 500001 }],
        userId: owner,
        invoice: { name: 'Sipho Dlamini', address: '12 Main Road', vatNumber: 'not-a-number' },
      }),
    (error) => isRefusal(error, 'INVOICE_DETAILS')
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  db.close();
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
