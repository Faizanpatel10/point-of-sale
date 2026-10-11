import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';
import { currentOpenShift } from '../src/lib/shifts.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const bread = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });
  addBarcode(db, bread, '6001111111111');
  return { db };
}

async function startApp(db, name = 'Suraya', pin = '1111') {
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

const get = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

test('opening the till records the float', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, '/shift/open', { amount: '500.00' }, cookie);

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/till');
    const shift = currentOpenShift(db);
    assert.equal(shift.opening_float_cents, 50000);
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable float is refused and nothing opens', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, '/shift/open', { amount: 'nope' }, cookie);

    assert.equal(response.status, 400);
    assert.match(await response.text(), /could not be read/i);
    assert.equal(currentOpenShift(db), null);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cashing up counts blind: no expected amount and no difference', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CARD' }, cookie);
    await post(base, '/till/pay', { method: 'CARD', card_ok: '1' }, cookie);

    const page = await (await get(base, '/shift/close', cookie)).text();
    assert.doesNotMatch(page, /Expected/);
    assert.doesNotMatch(page, /R517\.50/, 'nothing to count towards');
    assert.doesNotMatch(page, /R500\.00/, 'not even the float, which gives the answer away early in the day');
    assert.match(page, /name="card"/, 'the card machine total is asked for');
    assert.doesNotMatch(page, /R17\.50/, 'nor what the card machine should say');

    const closed = await post(base, '/shift/close', { amount: '510.00', card: '17.00' }, cookie);
    assert.equal(closed.status, 302);
    const result = await (await fetch(`${base}${closed.headers.get('location')}`, { headers: { cookie } })).text();

    assert.match(result, /R510\.00/, 'what they counted');
    assert.doesNotMatch(result, /R517\.50/);
    assert.doesNotMatch(result, /R-7\.50/);
    assert.doesNotMatch(result, /R-0\.50/);
    const shift = db.prepare('SELECT variance_cents, card_variance_cents FROM shifts').get();
    assert.equal(shift.variance_cents, -750, 'still worked out and kept');
    assert.equal(shift.card_variance_cents, -50);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager cashing up sees expected, counted, and the difference', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CARD' }, cookie);
    await post(base, '/till/pay', { method: 'CARD', card_ok: '1' }, cookie);

    const page = await (await get(base, '/shift/close', cookie)).text();
    assert.match(page, /Expected/);
    assert.match(page, /R517\.50/, 'float plus the loaf');
    assert.match(page, /R17\.50/, 'what the card machine should say');

    const closed = await post(base, '/shift/close', { amount: '510.00', card: '17.00' }, cookie);
    assert.equal(closed.status, 302);
    const result = await (await fetch(`${base}${closed.headers.get('location')}`, { headers: { cookie } })).text();

    assert.match(result, /R517\.50/, 'expected');
    assert.match(result, /R510\.00/, 'counted');
    assert.match(result, /R-7\.50/, 'shortage');
    assert.match(result, /Card machine/);
    assert.match(result, /R17\.00/, 'card machine counted');
    assert.match(result, /R-0\.50/, 'card difference');
    assert.equal(currentOpenShift(db), null);
  } finally {
    await stopApp(server, db);
  }
});

test('a counted drawer that cannot be read leaves the shift open', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    const response = await post(base, '/shift/close', { amount: '', card: '0' }, cookie);
    assert.equal(response.status, 400);

    const noCard = await post(base, '/shift/close', { amount: '500.00', card: '' }, cookie);
    assert.equal(noCard.status, 400, 'the card machine total is needed too; type 0 if there were no card sales');
    assert.ok(currentOpenShift(db), 'still open, so they can try again');
  } finally {
    await stopApp(server, db);
  }
});

test('opening and cashing up need somebody signed in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const open = await post(base, '/shift/open', { amount: '500.00' }, '');
    const close = await get(base, '/shift/close', '');

    assert.equal(open.headers.get('location'), '/login');
    assert.equal(close.headers.get('location'), '/login');
    assert.equal(currentOpenShift(db), null);
  } finally {
    await stopApp(server, db);
  }
});

test('More offers to open the till, not the busy screen', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const more = await (await get(base, '/till/more', cookie)).text();
    const till = await (await get(base, '/till', cookie)).text();

    assert.match(more, /href="\/shift\/open"/);
    assert.match(more, /Open till/);
    assert.doesNotMatch(till, /href="\/shift\//, 'cash-up is not a till button');
  } finally {
    await stopApp(server, db);
  }
});

test('once the till is open, More offers to cash up instead', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    const more = await (await get(base, '/till/more', cookie)).text();

    assert.match(more, /href="\/shift\/close"/);
    assert.match(more, /Cash up/);
    assert.doesNotMatch(more, /href="\/shift\/open"/);
  } finally {
    await stopApp(server, db);
  }
});

test('cash taken to the safe is witnessed by a manager and comes off what the drawer should hold', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    const more = await (await get(base, '/till/more', cookie)).text();
    assert.match(more, /href="\/shift\/drop"/);

    const page = await (await get(base, '/shift/drop', cookie)).text();
    assert.match(page, /name="amount"/);
    assert.match(page, /name="witness_name"/);
    assert.match(page, /name="witness_pin"/);

    const wrong = await post(base, '/shift/drop', { amount: '200', witness_name: 'Nomsa', witness_pin: '9999' }, cookie);
    assert.equal(wrong.status, 401);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cash_drops').get().n, 0);

    const cashier = await post(base, '/shift/drop', { amount: '200', witness_name: 'Suraya', witness_pin: '1111' }, cookie);
    assert.equal(cashier.status, 401, 'a cashier cannot witness');

    const done = await post(base, '/shift/drop', { amount: '200', witness_name: 'Nomsa', witness_pin: '2222' }, cookie);
    assert.equal(done.status, 302);
    assert.equal(done.headers.get('location'), '/till');
    assert.equal(db.prepare('SELECT amount_cents FROM cash_drops').get().amount_cents, 20000);

    await post(base, '/shift/close', { amount: '300.00', card: '0' }, cookie);
    assert.equal(db.prepare('SELECT variance_cents FROM shifts').get().variance_cents, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager cannot witness their own cash drop', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    const response = await post(base, '/shift/drop', { amount: '200', witness_name: 'Nomsa', witness_pin: '2222' }, cookie);

    assert.equal(response.status, 400);
    assert.match(await response.text(), /somebody else/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cash_drops').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable drop amount is refused, and a drop needs an open till', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const closed = await get(base, '/shift/drop', cookie);
    assert.equal(closed.headers.get('location'), '/shift/open');

    await post(base, '/shift/open', { amount: '500.00' }, cookie);
    const response = await post(base, '/shift/drop', { amount: 'lots', witness_name: 'Nomsa', witness_pin: '2222' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cash_drops').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('open till asks for cash in the drawer, not a float', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const page = await (await get(base, '/shift/open', cookie)).text();
    assert.match(page, /Cash in the drawer/);
    assert.equal(page.includes('Opening float'), false);
  } finally {
    await stopApp(server, db);
  }
});

test('the money box and the button on open till and cash up do not sit on top of each other', () => {
  const css = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');
  const start = css.indexOf('.drawer-form');
  assert.notEqual(start, -1, 'open till and cash up share one form layout');
  const block = css.slice(start, css.indexOf('}', start));
  assert.match(block, /gap:/);
});

// The inner amount field is width: 0 and grows with flex. If this form
// shrinks its children to their content, the box collapses to the R.
test('the drawer money box has room for digits, not only the R', () => {
  const css = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');
  const start = css.indexOf('.drawer-form {');
  assert.notEqual(start, -1);
  const block = css.slice(start, css.indexOf('}', start));
  assert.equal(
    block.includes('flex-start'),
    false,
    'flex-start shrinks the money box to the R'
  );
});
