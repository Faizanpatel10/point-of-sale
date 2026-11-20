import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, customerBalance, recordCharge } from '../src/lib/credit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const bread = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });
  addBarcode(db, bread, '6001111111111');
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  return { db, bread, cashier };
}

// The till turns away anyone without a session, so every request below carries
// this one unless it says otherwise.
let signedIn = '';

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  signedIn = await signIn(base);
  return { server, base };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields = {}, cookie = signedIn) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base) {
  // Empty on purpose: whatever the last app handed out has nothing to do with
  // this one, and signing in is what produces the cookie.
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const till = async (base) => (await fetch(`${base}/till`, { headers: { cookie: signedIn } })).text();

test('Credit is offered as a way to pay', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    assert.match(await till(base), /value="CREDIT"/);
  } finally {
    await stopApp(server, db);
  }
});

test('a sale goes on a customer account with just their name', async () => {
  const { db, cashier } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' }); // R17.50

    // Name only: the amount defaults to what is owed, the phone is optional,
    // and nothing about the goods has to be typed again.
    const paid = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    assert.equal(paid.status, 302);
    const sale = db.prepare('SELECT total_cents, status FROM sales').get();
    assert.deepEqual(sale, { total_cents: 1750, status: 'COMPLETE' });

    const customer = db.prepare('SELECT id, name FROM customers').get();
    assert.equal(customer.name, 'Thandi');
    assert.equal(customerBalance(db, customer.id), 1750, 'and she owes it');

    const payment = db.prepare('SELECT method, amount_cents, customer_id FROM payments').get();
    assert.deepEqual(payment, { method: 'CREDIT', amount_cents: 1750, customer_id: customer.id });

    const entry = db.prepare('SELECT type, amount_cents, sale_id, user_id FROM customer_ledger').get();
    assert.deepEqual(entry, {
      type: 'CHARGE',
      amount_cents: 1750,
      sale_id: db.prepare('SELECT id FROM sales').get().id,
      user_id: cashier,
    });
  } finally {
    await stopApp(server, db);
  }
});

test('the ledger entry is stamped with the date and time by itself', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    assert.match(db.prepare('SELECT datetime FROM customer_ledger').get().datetime, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    await stopApp(server, db);
  }
});

test('the goods are on the sale, so the page can be checked against them', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    const line = db.prepare('SELECT description, line_total_cents FROM sale_items').get();
    assert.deepEqual(line, { description: 'Brown bread', line_total_cents: 1750 });
  } finally {
    await stopApp(server, db);
  }
});

test('a phone number is taken when offered', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(
      base,
      '/till/pay',
      { method: 'CREDIT', customer_name: 'Thandi', customer_phone: '0821234567' },
      cookie
    );

    assert.equal(db.prepare('SELECT phone FROM customers').get().phone, '0821234567');
  } finally {
    await stopApp(server, db);
  }
});

test('credit with no name is refused and nothing is recorded', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });

    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: '  ' }, cookie);

    assert.equal(refused.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('part of a sale can go on credit and the rest in cash', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' }); // R100 open-price line

    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi', amount: '40.00' }, cookie);
    assert.match(await till(base), /id="remaining"[\s\S]{0,120}?R60\.00/);

    await post(base, '/till/pay', { method: 'CASH', amount: '60.00' }, cookie);

    assert.deepEqual(
      db.prepare('SELECT method, amount_cents FROM payments ORDER BY id').all(),
      [
        { method: 'CREDIT', amount_cents: 4000 },
        { method: 'CASH', amount_cents: 6000 },
      ]
    );
    const customer = db.prepare('SELECT id FROM customers').get();
    assert.equal(customerBalance(db, customer.id), 4000, 'only the credit part is owed');
  } finally {
    await stopApp(server, db);
  }
});

test('an existing customer is recognised rather than duplicated', async () => {
  const { db, cashier } = shop();
  const existing = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  recordCharge(db, { customerId: existing, amountCents: 5000, saleId: null, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'thandi' }, cookie);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
    assert.equal(customerBalance(db, existing), 6750, 'added to what was already owed');
  } finally {
    await stopApp(server, db);
  }
});

test('credit needs a signed-in cashier like every other payment', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    // Deliberately no cookie: this is the request that must be refused.
    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, '');

    // The guard on the whole till turns the request away before /pay reaches
    // its own refusal, so signing in is now demanded at the door.
    assert.equal(refused.status, 302);
    assert.equal(refused.headers.get('location'), '/login');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a credit amount beyond what is owed is refused', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });

    const refused = await post(
      base,
      '/till/pay',
      { method: 'CREDIT', customer_name: 'Thandi', amount: '50.00' },
      cookie
    );

    assert.equal(refused.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a failed sale leaves no charge on the account', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    // A line pointing at a product that does not exist: the sale breaks after
    // the customer would have been charged.
    await post(base, '/till/enter', { entry: '6001111111111' });
    db.prepare('DELETE FROM product_barcodes').run();
    db.prepare('DELETE FROM products').run();

    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie).catch(() => {});

    // Either the sale went through whole or nothing did. A charge with no sale
    // behind it is money the customer can rightly refuse to pay.
    const sales = db.prepare('SELECT COUNT(*) AS n FROM sales').get().n;
    const entries = db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n;
    assert.equal(sales, entries, 'the sale and the charge stand or fall together');
  } finally {
    await stopApp(server, db);
  }
});

test('on-account is refused when it would pass the credit limit', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 1000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' }); // R17.50

    const refused = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /credit limit/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('over the limit, the till asks for a manager and keeps the name typed', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 1000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    const html = await (await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie)).text();

    assert.match(html, /name="manager_name"/);
    assert.match(html, /name="manager_pin"/);
    assert.match(html, /name="customer_name"[^>]*value="Thandi"/);
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong manager PIN, or a cashier vouching for themselves, still refuses', async () => {
  const { db } = shop();
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 1000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    for (const [name, pin] of [['Nomsa', '0000'], ['Suraya', '1111']]) {
      const refused = await post(
        base,
        '/till/pay',
        { method: 'CREDIT', customer_name: 'Thandi', manager_name: name, manager_pin: pin },
        cookie
      );
      assert.equal(refused.status, 401, name);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager can let a sale go over the limit, and it is in the audit log', async () => {
  const { db } = shop();
  const manager = createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 1000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    const allowed = await post(
      base,
      '/till/pay',
      { method: 'CREDIT', customer_name: 'Thandi', manager_name: 'Nomsa', manager_pin: '2222' },
      cookie
    );

    assert.equal(allowed.status, 302);
    assert.equal(customerBalance(db, thandi), 1750);
    const audit = db.prepare("SELECT user_id, after FROM audit_log WHERE action = 'CREDIT_OVER_LIMIT'").all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].user_id, manager);
    const sale = db.prepare('SELECT sale_number FROM sales').get();
    assert.deepEqual(JSON.parse(audit[0].after), {
      sale_number: sale.sale_number,
      name: 'Thandi',
      amount_cents: 1750,
      balance_before_cents: 0,
      limit_cents: 1000,
    });
  } finally {
    await stopApp(server, db);
  }
});

test('two credit parts for one customer are checked together against the limit', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 2000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' }); // R100 open-price line
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi', amount: '15.00' }, cookie);

    const second = await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'thandi', amount: '15.00' }, cookie);
    assert.equal(second.status, 400, 'R15 + R15 passes a R20 limit');
    assert.match(await second.text(), /name="manager_pin"/);

    await post(base, '/till/pay', { method: 'CASH', amount: '85.00' }, cookie);
    assert.equal(customerBalance(db, thandi), 1500);
  } finally {
    await stopApp(server, db);
  }
});

test('the limit is checked again when the sale is written, not only when Credit was pressed', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 2000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi', amount: '15.00' }, cookie);
    recordCharge(db, { customerId: thandi, amountCents: 1000, saleId: null, userId: cashier });

    const refused = await post(base, '/till/pay', { method: 'CASH', amount: '85.00' }, cookie);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /credit limit/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0, 'no sale');
    assert.equal(customerBalance(db, thandi), 1000, 'and no charge for it');
    assert.match(await till(base), /id="remaining"[\s\S]{0,120}?R85\.00/, 'the sale is still on the till');
  } finally {
    await stopApp(server, db);
  }
});

test('on-account within the limit still completes', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 2000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 1);
    assert.equal(customerBalance(db, db.prepare('SELECT id FROM customers').get().id), 1750);
  } finally {
    await stopApp(server, db);
  }
});

test('typing in They gave then Credit still asks for the name, it does not reload the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '14' });
    const asked = await post(base, '/till/pay', { method: 'CREDIT', amount: '14.00' }, cookie);
    const html = await asked.text();

    assert.equal(asked.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
    assert.match(html, /name="customer_name"/);
    assert.match(html, /id="record-credit"/);
    assert.doesNotMatch(html, /value="CASH"/);
    assert.match(html, /name="credit_amount"[^>]*value="14.00"/);
  } finally {
    await stopApp(server, db);
  }
});

test('Credit keeps working sale after sale, including when method is posted twice', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);

    for (let n = 1; n <= 12; n += 1) {
      await post(base, '/till/enter', { entry: '10' }, cookie);
      const asked = await post(base, '/till/pay', { method: 'CREDIT' }, cookie);
      const html = await asked.text();
      assert.equal(asked.status, 400, `sale ${n} must ask for the name`);
      assert.match(html, /name="customer_name"/);
      assert.doesNotMatch(html, /value="CASH"/);

      const recorded = await post(
        base,
        '/till/pay',
        { method: 'CREDIT', customer_name: 'Thandi' },
        cookie
      );
      assert.equal(recorded.status, 302, `sale ${n} must complete`);
    }

    await post(base, '/till/enter', { entry: '10' }, cookie);
    const after = await fetch(`${base}/till/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: 'method=CREDIT&method=CREDIT&customer_name=Thandi',
      redirect: 'manual',
    });

    assert.equal(after.status, 302, 'a duplicate method field must still record credit');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 13);
  } finally {
    await stopApp(server, db);
  }
});
