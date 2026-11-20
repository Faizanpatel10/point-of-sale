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
import { whoDidWhat } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const suraya = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const nomsa = createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, suraya, nomsa, bread };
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

const audit = (db, action) =>
  db
    .prepare('SELECT * FROM audit_log WHERE action = ?')
    .all(action)
    .map((row) => ({ ...row, after: JSON.parse(row.after) }));

test('taking a line off the sale is recorded with who did it and what it was worth', async () => {
  const { db, suraya } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/line/0/remove', {}, cookie);

    const removed = audit(db, 'LINE_REMOVED');
    assert.equal(removed.length, 1);
    assert.equal(removed[0].user_id, suraya);
    assert.equal(removed[0].after.description, 'Brown bread');
    assert.equal(removed[0].after.qty, 2);
    assert.equal(removed[0].after.line_total_cents, 3500);

    await post(base, '/till/line/5/remove', {}, cookie);
    assert.equal(audit(db, 'LINE_REMOVED').length, 1, 'no line there, nothing recorded');
  } finally {
    await stopApp(server, db);
  }
});

test('clearing a sale with goods on it is recorded; clearing an empty one is not', async () => {
  const { db, suraya } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, '/till/void', {}, cookie);
    assert.equal(audit(db, 'SALE_CLEARED').length, 0);

    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/void', {}, cookie);

    const cleared = audit(db, 'SALE_CLEARED');
    assert.equal(cleared.length, 1);
    assert.equal(cleared[0].user_id, suraya);
    assert.equal(cleared[0].after.lines, 1);
    assert.equal(cleared[0].after.total_cents, 1750);
  } finally {
    await stopApp(server, db);
  }
});

test('who did what counts each person\'s sales, voids, returns, discounts, price changes and things taken off', () => {
  const { db, suraya, nomsa, bread } = shop();
  const from = '2026-08-22T07:00:00.000Z';
  const at = (time) => new Date(`2026-08-22T${time}:00.000Z`);

  const sold = completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [],
    userId: suraya,
    now: at('08:00'),
  });
  completeSale(db, {
    cart: addLine([], bread, 2),
    payments: [{ method: 'CASH', amount_cents: 3000 }],
    adjustments: [{ type: 'DISCOUNT', amount_cents: 500, reason: 'damaged', authorised_by: nomsa }],
    userId: suraya,
    now: at('09:00'),
  });
  const repriced = { ...bread, price_cents: 1500 };
  const repricedLine = addLine([], repriced, 1).map((line) => ({
    ...line,
    original_unit_price_cents: 1750,
    price_overridden: 1,
  }));
  completeSale(db, {
    cart: repricedLine,
    payments: [{ method: 'CASH', amount_cents: 1500 }],
    adjustments: [],
    userId: suraya,
    now: at('09:30'),
  });
  // A round-down at the till has no reason; rounding cash to 5c does, and is
  // not something anybody chose.
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1700 }],
    adjustments: [{ type: 'ROUNDING', amount_cents: 50, reason: null, authorised_by: suraya }],
    userId: suraya,
    now: at('09:40'),
  });
  completeSale(db, {
    cart: addLine([], { ...bread, price_cents: 1748 }, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [{ type: 'ROUNDING', amount_cents: -2, reason: 'Cash rounded to the nearest 5c', authorised_by: suraya }],
    userId: suraya,
    now: at('09:45'),
  });
  db.prepare("UPDATE sales SET status = 'VOID', voided_by = ?, voided_at = ?, void_reason = 'wrong' WHERE id = ?").run(
    nomsa,
    '2026-08-22T10:00:00.000Z',
    sold
  );
  db.prepare(
    `INSERT INTO refunds (sale_id, datetime, user_id, reason, amount_cents, method)
     VALUES (?, '2026-08-22T11:00:00.000Z', ?, 'stale', 1750, 'CASH')`
  ).run(sold, suraya);
  for (const [action, time] of [
    ['LINE_REMOVED', '12:00'],
    ['LINE_REMOVED', '12:05'],
    ['SALE_CLEARED', '12:10'],
  ]) {
    db.prepare(
      "INSERT INTO audit_log (datetime, user_id, action, entity, after) VALUES (?, ?, ?, 'cart', '{}')"
    ).run(`2026-08-22T${time}:00.000Z`, suraya, action);
  }
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [],
    userId: suraya,
    now: at('06:00'),
  });

  const rows = whoDidWhat(db, { from, to: '2026-08-22T18:00:00.000Z' });

  assert.deepEqual(rows, [
    {
      name: 'Nomsa',
      sales: 0,
      voids: 1,
      returns: 0,
      return_cents: 0,
      discounts: 0,
      discount_cents: 0,
      round_downs: 0,
      round_down_cents: 0,
      price_changes: 0,
      lines_removed: 0,
      sales_cleared: 0,
    },
    {
      name: 'Suraya',
      sales: 4,
      voids: 0,
      returns: 1,
      return_cents: 1750,
      discounts: 1,
      discount_cents: 500,
      round_downs: 1,
      round_down_cents: 50,
      price_changes: 1,
      lines_removed: 2,
      sales_cleared: 1,
    },
  ]);
  db.close();
});

test('a manager sees who did what on the cash-up; a cashier does not', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cashier = await signIn(base, 'Suraya', '1111');
    await post(base, '/shift/open', { amount: '0' }, cashier);
    await post(base, '/till/enter', { entry: '6001111111111' }, cashier);
    await post(base, '/till/line/0/remove', {}, cashier);
    const blind = await post(base, '/shift/close', { amount: '0', card: '0' }, cashier);
    const blindPage = await (await fetch(`${base}${blind.headers.get('location')}`, { headers: { cookie: cashier } })).text();
    assert.doesNotMatch(blindPage, /Who did what/);

    await post(base, '/shift/open', { amount: '0' }, cashier);
    await post(base, '/till/enter', { entry: '6001111111111' }, cashier);
    await post(base, '/till/line/0/remove', {}, cashier);
    const manager = await signIn(base, 'Nomsa', '2222');
    const closed = await post(base, '/shift/close', { amount: '0', card: '0' }, manager);
    const page = await (await fetch(`${base}${closed.headers.get('location')}`, { headers: { cookie: manager } })).text();

    assert.match(page, /Who did what/);
    assert.match(page, /Suraya/);
    assert.match(page, /Taken off the sale/);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager reaches a cashier\'s blind cash-up, with who did what, from the audit log', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cashier = await signIn(base, 'Suraya', '1111');
    await post(base, '/shift/open', { amount: '0' }, cashier);
    await post(base, '/shift/close', { amount: '0', card: '0' }, cashier);
    const shiftId = db.prepare('SELECT id FROM shifts').get().id;

    const manager = await signIn(base, 'Nomsa', '2222');
    const audit = await (await fetch(`${base}/audit`, { headers: { cookie: manager } })).text();
    assert.ok(audit.includes(`href="/shift/${shiftId}"`));
    assert.ok(audit.includes('Open cash-up'));

    const result = await (await fetch(`${base}/shift/${shiftId}`, { headers: { cookie: manager } })).text();
    assert.match(result, /Who did what/);
  } finally {
    await stopApp(server, db);
  }
});

test('More no longer tells the cashier that clearing a sale leaves no record', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const more = await (await fetch(`${base}/till/more`, { headers: { cookie } })).text();
    assert.equal(more.includes('Nothing is recorded'), false);
    assert.ok(more.includes('noted that you cleared it'));
  } finally {
    await stopApp(server, db);
  }
});

test('the audit page reads cash drops, things taken off, cleared sales and the card count in words', async () => {
  const { db, suraya, nomsa } = shop();
  const now = '2026-08-22T12:00:00.000Z';
  const write = (action, after) =>
    db
      .prepare("INSERT INTO audit_log (datetime, user_id, action, entity, after) VALUES (?, ?, ?, 'x', ?)")
      .run(now, suraya, action, JSON.stringify(after));
  write('CASH_DROP', { amount_cents: 20000, witness_id: nomsa, witness_name: 'Nomsa' });
  write('LINE_REMOVED', { description: 'Brown bread', qty: 2, line_total_cents: 3500 });
  write('SALE_CLEARED', { lines: 3, total_cents: 4200 });
  write('CASH_UP', {
    counted_cash_cents: 100,
    expected_cash_cents: 100,
    variance_cents: 0,
    counted_card_cents: 2900,
    expected_card_cents: 3000,
    card_variance_cents: -100,
  });
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Nomsa', '2222');
    const html = await (await fetch(`${base}/audit`, { headers: { cookie } })).text();

    assert.match(html, /Cash to the safe/);
    assert.match(html, /R200\.00/);
    assert.match(html, /Nomsa/, 'who watched');
    assert.match(html, /Taken off the sale/);
    assert.match(html, /Brown bread/);
    assert.match(html, /R35\.00/);
    assert.match(html, /Sale cleared/);
    assert.match(html, /R42\.00/);
    assert.match(html, /R29\.00/);
    assert.match(html, /R-1\.00/);
  } finally {
    await stopApp(server, db);
  }
});
