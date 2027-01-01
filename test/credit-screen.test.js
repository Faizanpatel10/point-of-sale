import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, customerBalance, recordCharge, creditAgeing } from '../src/lib/credit.js';
import { shopDate, shopToday } from '../src/lib/when.js';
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
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  return { db, bread, cashier };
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

test('the credit book lists who owes what, most owed first', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  const sipho = findOrCreateCustomer(db, { name: 'Sipho' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  recordCharge(db, { customerId: sipho, amountCents: 12000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const html = await get(base, '/credit', cookie);

    assert.match(html, /Sipho/);
    assert.match(html, /Thandi/);
    assert.ok(html.indexOf('Sipho') < html.indexOf('Thandi'), 'the biggest debt is at the top');
    assert.match(html, /R120\.00/);
    assert.match(html, /R50\.00/);
    assert.match(html, /R170\.00/, 'and what the book is owed altogether');
    assert.match(html, /0821234567/, 'with a number to call');
    assert.match(html, />Date</);
    assert.match(html, />Time</);
  } finally {
    await stopApp(server, db);
  }
});

test('the credit book shows how old each debt is, and the totals for the whole book', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const sipho = findOrCreateCustomer(db, { name: 'Sipho' });
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  recordCharge(db, { customerId: thandi, amountCents: 12300, userId: cashier, now: daysAgo(90) });
  recordCharge(db, { customerId: thandi, amountCents: 4500, userId: cashier, now: daysAgo(2) });
  recordCharge(db, { customerId: sipho, amountCents: 6700, userId: cashier, now: daysAgo(45) });
  const { server, base } = await startApp(db);

  try {
    const html = await get(base, '/credit', await signIn(base));

    for (const heading of ['0–7 days', '8–30 days', '31–60 days', 'Over 60 days']) {
      assert.ok(html.includes(heading), heading);
    }
    const row = (name) => html.slice(html.indexOf(`>${name}</a>`), html.indexOf('</tr>', html.indexOf(`>${name}</a>`)));
    assert.match(row('Thandi'), /R45\.00[\s\S]*R0\.00[\s\S]*R0\.00[\s\S]*R123\.00/);
    assert.match(row('Sipho'), /R0\.00[\s\S]*R0\.00[\s\S]*R67\.00[\s\S]*R0\.00/);
    assert.ok(html.includes('id="over-60-total"'));
    assert.match(html.slice(html.indexOf('id="over-60-total"')), /^[^<]*>R123\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer can be found by name when the book is long', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  findOrCreateCustomer(db, { name: 'Sipho' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const html = await get(base, '/credit?q=than', cookie);

    assert.match(html, /Thandi/);
    assert.doesNotMatch(html, /Sipho/);
  } finally {
    await stopApp(server, db);
  }
});

test('a customer page reads like the paper page did', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const paid = await post(base, `/credit/${thandi}/payment`, { amount: '20.00' }, cookie);

    const html = await get(base, paid.headers.get('location'), cookie);

    assert.match(html, /Thandi/);
    assert.match(html, /0821234567/);
    assert.match(html, /R30\.00/, 'what is still owed');
    assert.match(html, /R50\.00/, 'the charge');
    assert.match(html, /R20\.00/, 'and the payment');
    assert.match(html, /Suraya/, 'and who wrote each line');
    assert.doesNotMatch(html, /name="credit_limit"/, 'a cashier does not set limits');
    assert.match(html, /id="payment-ok"/);
  } finally {
    await stopApp(server, db);
  }
});

test('a payment against an account reduces the balance and says who took it', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const response = await post(base, `/credit/${thandi}/payment`, { amount: '20.00' }, cookie);

    assert.equal(response.status, 302);
    assert.equal(customerBalance(db, thandi), 3000);

    const entry = db
      .prepare("SELECT type, amount_cents, user_id FROM customer_ledger WHERE type = 'PAYMENT'")
      .get();
    assert.deepEqual(entry, { type: 'PAYMENT', amount_cents: -2000, user_id: cashier });
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable or zero payment is refused and the balance holds', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);

    for (const amount of ['abc', '0', '-5.00', '']) {
      const refused = await post(base, `/credit/${thandi}/payment`, { amount }, cookie);
      assert.equal(refused.status, 400, `"${amount}" must be refused`);
    }

    assert.equal(customerBalance(db, thandi), 5000);
  } finally {
    await stopApp(server, db);
  }
});

test('the credit book is only for someone signed in', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    // Balances and phone numbers are customers' personal information.
    const list = await fetch(`${base}/credit`, { redirect: 'manual' });
    assert.equal(list.status, 302);
    assert.equal(list.headers.get('location'), '/login');

    const page = await fetch(`${base}/credit/${thandi}`, { redirect: 'manual' });
    assert.equal(page.status, 302);

    const paid = await post(base, `/credit/${thandi}/payment`, { amount: '20.00' });
    assert.equal(paid.status, 302);
    assert.equal(customerBalance(db, thandi), 5000, 'and nothing was recorded');
  } finally {
    await stopApp(server, db);
  }
});

test('a customer who does not exist is a 404, not a blank page', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    assert.equal((await fetch(`${base}/credit/999`, { headers: { cookie } })).status, 404);
    assert.equal((await post(base, '/credit/999/payment', { amount: '20.00' }, cookie)).status, 404);
  } finally {
    await stopApp(server, db);
  }
});

test('a charge made at the till shows on the page with its sale', async () => {
  const { db } = shop();
  findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi' }, cookie);

    const customer = db.prepare('SELECT id FROM customers').get().id;
    const html = await get(base, `/credit/${customer}`, cookie);

    assert.match(html, /R17\.50/);
    assert.match(html, /0001/, 'the sale number is on the line');
    assert.match(html, /\/sales\/\d+\/receipt/, 'and the receipt is one tap away');
  } finally {
    await stopApp(server, db);
  }
});

test('the credit book is reachable from the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    assert.match(await get(base, '/till', cookie), /href="\/credit"/);
  } finally {
    await stopApp(server, db);
  }
});

test('an empty book says so rather than showing an empty table', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const html = await get(base, '/credit', cookie);

    assert.match(html, /Nobody owes anything/i);
  } finally {
    await stopApp(server, db);
  }
});

test('a credit limit can be set on a customer who is already in the book', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const saved = await post(base, `/credit/${thandi}/limit`, { credit_limit: '200.00' }, cookie);

    assert.equal(saved.status, 302);
    assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(thandi).credit_limit_cents, 20000);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot change a credit limit', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 20000 });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const raised = await post(base, `/credit/${thandi}/limit`, { credit_limit: '5000.00' }, cookie);
    const removed = await post(base, `/credit/${thandi}/limit`, { credit_limit: '' }, cookie);

    assert.equal(raised.status, 403);
    assert.equal(removed.status, 403);
    assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(thandi).credit_limit_cents, 20000);
  } finally {
    await stopApp(server, db);
  }
});

test('the customer page is take-payment and a limit, with room to type', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const html = await get(base, `/credit/${thandi}`, cookie);

    assert.match(html, /They paid/);
    assert.equal((html.match(/They paid/g) ?? []).length, 1, 'the heading is not repeated');
    assert.match(html, /Take payment/);
    assert.doesNotMatch(html, /Save limit/, 'a cashier does not set limits');
    assert.doesNotMatch(html, /money-field--inline/, 'the boxes are full-size so digits are not hidden');
    assert.doesNotMatch(html, /They took/, 'a cashier does not add to what people owe by hand');

    const managerHtml = await get(base, `/credit/${thandi}`, await signIn(base, 'Nomsa', '2222'));
    assert.match(managerHtml, /They took/);
    assert.match(managerHtml, /Add to what they owe/);
    assert.match(managerHtml, /Save limit/);
    assert.equal((managerHtml.match(/Credit limit/g) ?? []).length, 1, 'the limit is named once');
    assert.doesNotMatch(managerHtml, /How much they may owe/);
    assert.doesNotMatch(managerHtml, /money-field--inline/, 'the boxes are full-size so digits are not hidden');
  } finally {
    await stopApp(server, db);
  }
});

test('a payment bigger than what they owe is refused', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const refused = await post(base, `/credit/${thandi}/payment`, { amount: '60.00' }, cookie);

    assert.equal(refused.status, 400);
    assert.equal(customerBalance(db, thandi), 5000);
  } finally {
    await stopApp(server, db);
  }
});

test('goods taken on paper can be added to the account from the page', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const added = await post(base, `/credit/${thandi}/charge`, { amount: '100.00' }, cookie);

    assert.equal(added.status, 302);
    assert.equal(customerBalance(db, thandi), 10000);
    assert.deepEqual(db.prepare('SELECT type, amount_cents FROM customer_ledger').get(), {
      type: 'CHARGE',
      amount_cents: 10000,
    });
  } finally {
    await stopApp(server, db);
  }
});

const shopDaysAgo = (days) => shopToday(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

test('a manager can write in old paper credit with the day it really happened', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const page = await get(base, `/credit/${thandi}`, cookie);
    assert.match(page, /name="date"/);
    // A date box that only accepts real days swallows 2026-02-30 and the
    // charge is saved as today. The box has to hand that text to the till.
    assert.match(page, /type="text" name="date"/);

    const took = await post(base, `/credit/${thandi}/charge`, { amount: '100.00', date: shopDaysAgo(40) }, cookie);
    const paid = await post(base, `/credit/${thandi}/payment`, { amount: '30.00', date: shopDaysAgo(35) }, cookie);

    assert.equal(took.status, 302);
    assert.equal(paid.status, 302);
    const rows = db.prepare('SELECT type, amount_cents, datetime FROM customer_ledger ORDER BY id').all();
    assert.deepEqual(
      rows.map((row) => [row.type, row.amount_cents, shopDate(row.datetime)]),
      [
        ['CHARGE', 10000, shopDaysAgo(40)],
        ['PAYMENT', -3000, shopDaysAgo(35)],
      ]
    );
    assert.equal(creditAgeing(db, thandi).days31to60, 7000, 'aged from the paper date, not today');

    const audit = db.prepare("SELECT after FROM audit_log WHERE action = 'CREDIT_BACKDATED' ORDER BY id").all();
    assert.equal(audit.length, 2, 'both written into the log');
    assert.deepEqual(JSON.parse(audit[0].after), {
      name: 'Thandi',
      type: 'CHARGE',
      amount_cents: 10000,
      date: shopDaysAgo(40),
    });
  } finally {
    await stopApp(server, db);
  }
});

test('a date in the future or one that cannot be read is refused', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const tomorrow = shopDaysAgo(-1);
    for (const date of [tomorrow, '2026-02-30', '2026-13-45', 'last week']) {
      const refused = await post(base, `/credit/${thandi}/charge`, { amount: '100.00', date }, cookie);
      assert.equal(refused.status, 400, date);
    }
    assert.equal(customerBalance(db, thandi), 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier takes payments today only, and cannot backdate one', async () => {
  const { db, cashier } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: cashier });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    assert.doesNotMatch(await get(base, `/credit/${thandi}`, cookie), /name="date"/);

    const backdated = await post(base, `/credit/${thandi}/payment`, { amount: '20.00', date: shopDaysAgo(10) }, cookie);
    assert.equal(backdated.status, 403);
    assert.equal(customerBalance(db, thandi), 5000);

    const today = await post(base, `/credit/${thandi}/payment`, { amount: '20.00', date: '' }, cookie);
    assert.equal(today.status, 302);
    assert.equal(customerBalance(db, thandi), 3000);
  } finally {
    await stopApp(server, db);
  }
});

test('a statement lists every line oldest first, with the balance and how old it is', async () => {
  const { db, cashier } = shop();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_name', 'Ayesha Spaza')").run();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  recordCharge(db, { customerId: thandi, amountCents: 10000, userId: cashier, now: daysAgo(70) });
  recordCharge(db, { customerId: thandi, amountCents: 2500, userId: cashier, now: daysAgo(3) });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const page = await get(base, `/credit/${thandi}`, cookie);
    assert.ok(page.includes(`href="/credit/${thandi}/statement"`), 'reachable from the customer page');

    const html = await get(base, `/credit/${thandi}/statement`, cookie);
    assert.match(html, /Statement/);
    assert.match(html, /Ayesha Spaza/);
    assert.match(html, /Thandi/);
    assert.match(html, /0821234567/);
    assert.ok(html.indexOf(shopDate(daysAgo(70).toISOString())) < html.indexOf(shopDate(daysAgo(3).toISOString())), 'oldest first');
    assert.match(html, /R125\.00/, 'what is owed');
    assert.match(html, /Over 60 days[\s\S]*R100\.00/);
    assert.match(html, /data-print/);
    assert.match(html, /<script src="\/app\.js"/);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot add to what somebody owes by hand', async () => {
  const { db } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const refused = await post(base, `/credit/${thandi}/charge`, { amount: '100.00' }, cookie);

    assert.equal(refused.status, 403);
    assert.equal(customerBalance(db, thandi), 0);
  } finally {
    await stopApp(server, db);
  }
});
