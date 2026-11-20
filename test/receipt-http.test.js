import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const bread = {
    id: 0,
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, userId, bread };
}

const sellBread = ({ db, userId, bread }, quantity = 2) =>
  completeSale(db, {
    cart: addLine([], bread, quantity),
    payments: [{ method: 'CASH', amount_cents: 1750 * quantity }],
    adjustments: [],
    userId,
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

const post = (base, path, fields = {}, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base) {
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const get = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie } });

test('GET /sales/:id/receipt renders any past sale', async () => {
  const fixture = shop();
  const saleId = sellBread(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    const response = await get(base, `/sales/${saleId}/receipt`, cookie);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Sale 0001/);
    assert.match(html, /TOTAL/);
    assert.match(html, /R35\.00/);
    assert.doesNotMatch(html, /Change/, 'a reprint shows no change figure');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('the fresh receipt shows change; a junk change parameter is ignored', async () => {
  const fixture = shop();
  const saleId = sellBread(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    const withChange = await (await get(base, `/sales/${saleId}/receipt?change=1500`, cookie)).text();
    assert.match(withChange, /Change[\s\S]{0,40}?R15\.00/);

    const junk = await (await get(base, `/sales/${saleId}/receipt?change=lots`, cookie)).text();
    assert.doesNotMatch(junk, /Change/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a receipt for a sale that never happened is a 404', async () => {
  const fixture = shop();
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    assert.equal((await get(base, '/sales/999/receipt', cookie)).status, 404);
    assert.equal((await get(base, '/sales/999/receipt.escpos', cookie)).status, 404);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('the printer endpoint serves raw ESC/POS bytes', async () => {
  const fixture = shop();
  const saleId = sellBread(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    const response = await get(base, `/sales/${saleId}/receipt.escpos`, cookie);

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/octet-stream/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1b, 0x40]);
    assert.deepEqual([...bytes.subarray(-4)], [0x1d, 0x56, 0x42, 0x03]);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('GET /sales lists past sales newest first, each with its receipt', async () => {
  const fixture = shop();
  sellBread(fixture, 1);
  sellBread(fixture, 2);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    const html = await (await get(base, '/sales', cookie)).text();

    assert.match(html, /0001/);
    assert.match(html, /0002/);
    assert.ok(html.indexOf('0002') < html.indexOf('0001'), 'newest first');
    assert.match(html, /\/sales\/\d+\/receipt/, 'reprint is one tap away');
    assert.match(html, /<th>[^<]*Time/);
    assert.match(html, /Complete/);
    assert.match(html, /Receipt \/ Return/);
    assert.ok(html.indexOf('href="/till"') < html.indexOf('<table'), 'back to the till sits above the list');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a sale number from the printout opens that sale', async () => {
  const fixture = shop();
  sellBread(fixture, 1);
  const second = sellBread(fixture, 2);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);
    const found = await fetch(`${base}/sales?q=0002`, { headers: { cookie }, redirect: 'manual' });

    assert.equal(found.status, 302);
    assert.equal(found.headers.get('location'), `/sales/${second}/receipt`);

    const receipt = await (await get(base, `/sales/${second}/receipt`, cookie)).text();
    assert.match(receipt, /Sale 0002/);
    assert.match(receipt, /Brown bread/);
    assert.match(receipt, /R35\.00/);

    const missing = await fetch(`${base}/sales?q=9999`, { headers: { cookie } });
    assert.equal(missing.status, 400);
    assert.match(await missing.text(), /No sale with that number/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('completing a sale at the till offers the receipt with the change on it', async () => {
  const fixture = shop();
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base);

    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    const link = till.match(/\/sales\/(\d+)\/receipt\?change=250/);
    assert.ok(link, 'the fresh sale links its receipt, change included');
    assert.match(till, /href="\/sales"/, 'and past sales are reachable for reprints');

    const receipt = await (await get(base, link[0], cookie)).text();
    assert.match(receipt, /Change[\s\S]{0,40}?R2\.50/, 'R20 on R17.50');
  } finally {
    await stopApp(server, fixture.db);
  }
});
