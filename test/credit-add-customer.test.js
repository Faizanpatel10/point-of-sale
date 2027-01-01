import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, recordCharge } from '../src/lib/credit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  return { db, cashier };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields = {}, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name = 'Suraya', pin = '1111') {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const get = async (base, path, cookie = '') =>
  (await fetch(`${base}${path}`, { headers: { cookie } })).text();

test('the credit book offers a way to add somebody new', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);

    assert.match(await get(base, '/credit', cookie), /href="\/credit\/new"/);

    const form = await get(base, '/credit/new', cookie);
    assert.match(form, /name="name"/);
    assert.match(form, /name="phone"/);
    assert.match(form, /name="address"/);
    assert.doesNotMatch(form, /name="credit_limit"/, 'a cashier does not set limits');

    const managerForm = await get(base, '/credit/new', await signIn(base, 'Nomsa', '2222'));
    assert.match(managerForm, /name="credit_limit"/);
  } finally {
    await stopApp(server, db);
  }
});

test('a new customer is created and their page opens', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');

    const created = await post(
      base,
      '/credit',
      { name: 'Thandi', phone: '0821234567', address: '12 Main Road', credit_limit: '1000.00' },
      cookie
    );

    assert.equal(created.status, 302);
    const customer = db.prepare('SELECT id, name, phone, address, credit_limit_cents FROM customers').get();
    assert.deepEqual(
      {
        name: customer.name,
        phone: customer.phone,
        address: customer.address,
        credit_limit_cents: customer.credit_limit_cents,
      },
      { name: 'Thandi', phone: '0821234567', address: '12 Main Road', credit_limit_cents: 100000 }
    );
    assert.equal(created.headers.get('location'), `/credit/${customer.id}`, 'straight to their page');
  } finally {
    await stopApp(server, db);
  }
});

test('a customer can be added with no phone number', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/credit', { name: 'Sipho' }, cookie);

    assert.deepEqual(db.prepare('SELECT name, phone, address, credit_limit_cents FROM customers').get(), {
      name: 'Sipho',
      phone: null,
      address: null,
      // Opened by a cashier: no credit until a manager sets a limit.
      credit_limit_cents: 0,
    });
  } finally {
    await stopApp(server, db);
  }
});

test('a name already in the book is refused instead of opening a second page', async () => {
  const { db, cashier } = shop();
  const existing = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: existing, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const again = await post(base, '/credit', { name: 'thandi' }, cookie);

    // A book has one page per person. Two Thandi pages is how money goes
    // missing, and opening the old page would hide that the name was refused.
    assert.equal(again.status, 400);
    assert.match(await again.text(), /already in the book/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
    assert.equal(db.prepare('SELECT SUM(amount_cents) AS n FROM customer_ledger').get().n, 5000);
  } finally {
    await stopApp(server, db);
  }
});

test('adding the same name with a blank limit does not wipe one already set', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    await post(base, '/credit', { name: 'Thandi', credit_limit: '1000.00' }, cookie);
    await post(base, '/credit', { name: 'Thandi' }, await signIn(base));

    assert.equal(db.prepare('SELECT credit_limit_cents FROM customers').get().credit_limit_cents, 100000);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot set a limit by adding a customer, new or already in the book', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 20000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const fresh = await post(base, '/credit', { name: 'Sipho', credit_limit: '1000.00' }, cookie);
    const existing = await post(base, '/credit', { name: 'Thandi', credit_limit: '5000.00' }, cookie);

    assert.equal(fresh.status, 403);
    assert.equal(existing.status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1, 'Sipho was not added');
    assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(thandi).credit_limit_cents, 20000);
  } finally {
    await stopApp(server, db);
  }
});

test('a nameless customer is refused', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const refused = await post(base, '/credit', { name: '   ' }, cookie);

    assert.equal(refused.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('adding a customer needs somebody signed in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const form = await fetch(`${base}/credit/new`, { redirect: 'manual' });
    assert.equal(form.status, 302);
    assert.equal(form.headers.get('location'), '/login');

    assert.equal((await post(base, '/credit', { name: 'Thandi' })).status, 302);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('the add-customer limit box is full-size, not a cramped R', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const form = await get(base, '/credit/new', cookie);

    assert.match(form, /class="money-field"/);
    assert.doesNotMatch(form, /money-field--inline/);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer page can rewrite name, phone and address', async () => {
  const { db } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821111111' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const page = await get(base, `/credit/${customer}`, cookie);
    assert.ok(page.includes(`action="/credit/${customer}/details"`));
    assert.match(page, /name="name"/);
    assert.match(page, /name="phone"/);
    assert.match(page, /name="address"/);

    const saved = await post(
      base,
      `/credit/${customer}/details`,
      { name: 'Thandi Nkosi', phone: '0822222222', address: '12 Main Road' },
      cookie
    );

    assert.equal(saved.status, 302);
    assert.deepEqual(db.prepare('SELECT name, phone, address FROM customers WHERE id = ?').get(customer), {
      name: 'Thandi Nkosi',
      phone: '0822222222',
      address: '12 Main Road',
    });
  } finally {
    await stopApp(server, db);
  }
});

test('a customer who owes nothing can be deleted after a warning', async () => {
  const { db } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const page = await get(base, `/credit/${customer}`, cookie);
    assert.ok(page.includes(`action="/credit/${customer}/delete"`));
    assert.match(page, /name="confirm"/);

    const refused = await post(base, `/credit/${customer}/delete`, {}, cookie);
    assert.equal(refused.status, 400);
    assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(customer).active, 1);

    const deleted = await post(base, `/credit/${customer}/delete`, { confirm: '1' }, cookie);
    assert.equal(deleted.status, 302);
    assert.equal(deleted.headers.get('location'), '/credit');
    assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(customer).active, 0);
    assert.doesNotMatch(await get(base, '/credit', cookie), /Thandi/);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer who still owes cannot be deleted', async () => {
  const { db, cashier } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: customer, amountCents: 500, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const refused = await post(base, `/credit/${customer}/delete`, { confirm: '1' }, cookie);

    assert.equal(refused.status, 400);
    assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(customer).active, 1);
    assert.match(await refused.text(), /still owe/);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot delete a customer', async () => {
  const { db } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const page = await get(base, `/credit/${customer}`, cookie);
    assert.ok(!page.includes(`action="/credit/${customer}/delete"`), 'no delete form for a cashier');

    const refused = await post(base, `/credit/${customer}/delete`, { confirm: '1' }, cookie);

    assert.equal(refused.status, 403);
    assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(customer).active, 1);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer added here can then be charged at the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/credit', { name: 'Thandi', phone: '0821234567' }, await signIn(base, 'Nomsa', '2222'));

    await post(base, '/till/enter', { entry: '45' }, cookie);
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1, 'still one page');
    const entry = db.prepare('SELECT type, amount_cents FROM customer_ledger').get();
    assert.deepEqual(entry, { type: 'CHARGE', amount_cents: 4500 });
  } finally {
    await stopApp(server, db);
  }
});
