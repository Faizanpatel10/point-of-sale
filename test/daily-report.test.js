import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { openShift, closeShift } from '../src/lib/shifts.js';
import { shopDayBounds } from '../src/lib/when.js';
import { dailyReport } from '../src/lib/report.js';
import { findOrCreateCustomer } from '../src/lib/credit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const BREAD = { id: 1, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
const MILK = { id: 2, name: 'Milk 1L', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2200 };

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const insert = db.prepare(
    'INSERT INTO products (id, name, sell_by, vat_code, price_cents) VALUES (?, ?, ?, ?, ?)'
  );
  insert.run(BREAD.id, BREAD.name, BREAD.sell_by, BREAD.vat_code, BREAD.price_cents);
  insert.run(MILK.id, MILK.name, MILK.sell_by, MILK.vat_code, MILK.price_cents);
  return { db, owner, manager, cashier };
}

const onDay = (stamp) => new Date(`${stamp}+02:00`);

test('a shop day is midnight to midnight in Johannesburg, not UTC', () => {
  const { from, to } = shopDayBounds('2026-08-22');
  assert.equal(from, '2026-08-21T22:00:00.000Z');
  assert.equal(to, '2026-08-22T22:00:00.000Z');
});

test('the daily report totals complete sales on that shop day', () => {
  const { db, owner } = shop();

  completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T10:00:00'),
  });
  completeSale(db, {
    cart: addLine([], MILK, 1),
    payments: [{ method: 'CARD', amount_cents: 2200 }],
    userId: owner,
    now: onDay('2026-08-22T18:00:00'),
  });
  completeSale(db, {
    cart: addLine([], BREAD, 2),
    payments: [{ method: 'CASH', amount_cents: 3500 }],
    userId: owner,
    now: onDay('2026-08-21T10:00:00'),
  });

  const report = dailyReport(db, '2026-08-22');
  assert.equal(report.salesTotalCents, 3950);
  assert.equal(report.saleCount, 2);
  db.close();
});

test('a sale just after midnight Johannesburg is this day, not yesterday UTC', () => {
  const { db, owner } = shop();

  completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T00:30:00'),
  });

  assert.equal(dailyReport(db, '2026-08-22').salesTotalCents, 1750);
  assert.equal(dailyReport(db, '2026-08-21').salesTotalCents, 0);
  db.close();
});

test('a voided sale is not in the day\'s takings', () => {
  const { db, owner } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T10:00:00'),
  });
  db.prepare("UPDATE sales SET status = 'VOID' WHERE id = ?").run(saleId);

  assert.equal(dailyReport(db, '2026-08-22').salesTotalCents, 0);
  assert.equal(dailyReport(db, '2026-08-22').payments.CASH, 0);
  db.close();
});

test('payments are split by method and adjustments by type', () => {
  const { db, owner } = shop();

  completeSale(db, {
    cart: addLine([], BREAD, 2),
    payments: [
      { method: 'CASH', amount_cents: 1000 },
      { method: 'CARD', amount_cents: 1500 },
      { method: 'EFT', amount_cents: 500 },
    ],
    adjustments: [{ type: 'DISCOUNT', amount_cents: 500, reason: 'Regular', authorised_by: owner }],
    userId: owner,
    now: onDay('2026-08-22T11:00:00'),
  });
  findOrCreateCustomer(db, { name: 'Thandi' });
  completeSale(db, {
    cart: addLine([], MILK, 1),
    payments: [{ method: 'CREDIT', amount_cents: 2000, customer_name: 'Thandi' }],
    adjustments: [{ type: 'ROUNDING', amount_cents: 200, authorised_by: owner }],
    userId: owner,
    now: onDay('2026-08-22T12:00:00'),
  });

  const report = dailyReport(db, '2026-08-22');
  assert.equal(report.payments.CASH, 1000);
  assert.equal(report.payments.CARD, 1500);
  assert.equal(report.payments.EFT, 500);
  assert.equal(report.payments.CREDIT, 2000);
  assert.equal(report.adjustments.DISCOUNT, 500);
  assert.equal(report.adjustments.ROUNDING, 200);
  assert.equal(report.adjustments.GIVEAWAY, 0);
  db.close();
});

test('top sellers are ranked by money taken, not by how many times they were scanned', () => {
  const { db, owner } = shop();

  completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T10:00:00'),
  });
  completeSale(db, {
    cart: addLine(addLine([], MILK, 1), MILK, 1),
    payments: [{ method: 'CASH', amount_cents: 4400 }],
    userId: owner,
    now: onDay('2026-08-22T11:00:00'),
  });

  assert.deepEqual(
    dailyReport(db, '2026-08-22').topSellers.map((row) => row.description),
    ['Milk 1L', 'Brown bread']
  );
  assert.equal(dailyReport(db, '2026-08-22').topSellers[0].cents, 4400);
  db.close();
});

test('cash-up variance is the shift that opened that shop day', () => {
  const { db, owner } = shop();
  openShift(db, {
    userId: owner,
    openingFloatCents: 50000,
    now: onDay('2026-08-22T08:00:00'),
  });
  completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T10:00:00'),
  });
  closeShift(db, { countedCashCents: 51000, countedCardCents: 0, now: onDay('2026-08-22T18:00:00') });

  const report = dailyReport(db, '2026-08-22');
  assert.equal(report.shifts.length, 1);
  assert.equal(report.shifts[0].expected_cash_cents, 51750);
  assert.equal(report.shifts[0].variance_cents, -750);
  db.close();
});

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

test('the owner and a manager can read the day, a cashier cannot', async () => {
  const { db, owner } = shop();
  completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: onDay('2026-08-22T10:00:00'),
  });
  const { server, base } = await startApp(db);

  try {
    const ownerCookie = await signIn(base, 'Ayesha', '1234');
    const page = await fetch(`${base}/report?date=2026-08-22`, { headers: { cookie: ownerCookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /R17\.50/);
    assert.match(html, /Cash today/);
    assert.match(html, /Card today/);
    assert.match(html, /Credit today/);

    const till = await (await fetch(`${base}/till`, { headers: { cookie: ownerCookie } })).text();
    assert.match(till, /href="\/report"/);

    const managerCookie = await signIn(base, 'Mo', '9999');
    assert.equal(
      (await fetch(`${base}/report?date=2026-08-22`, { headers: { cookie: managerCookie } })).status,
      200
    );

    const cashierCookie = await signIn(base, 'Suraya', '1111');
    assert.equal(
      (await fetch(`${base}/report?date=2026-08-22`, { headers: { cookie: cashierCookie } })).status,
      403
    );
    const cashierTill = await (await fetch(`${base}/till`, { headers: { cookie: cashierCookie } })).text();
    assert.doesNotMatch(cashierTill, /href="\/report"/);
  } finally {
    await stopApp(server, db);
  }
});

test('the report is not open to someone who has not signed in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/report`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});
