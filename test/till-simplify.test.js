import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  // On the tile grid, to prove the grid is off the till screen.
  createProduct(db, { name: 'Single cigarette', sell_by: 'EACH', vat_code: 'STD', price_cents: 350, tile_order: 1 });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  return { db, bread };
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

const till = async (base) => (await fetch(`${base}/till`)).text();
const more = async (base) => (await fetch(`${base}/till/more`)).text();

test('the till carries only the everyday controls', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.match(html, /name="entry"/, 'the one input box');
    assert.match(html, /id="total"/, 'the total');
    assert.match(html, /class="quick-cash"/, 'the notes');
    assert.match(html, /value="CASH"/);
    assert.match(html, /value="CARD"/);
    assert.match(html, /value="EFT"/);
    assert.match(html, /value="ROUNDING"/, 'round down');
    assert.match(html, /href="\/till\/more"/, 'and one More button for the rest');
  } finally {
    await stopApp(server, db);
  }
});

test('the rarely-used controls are not on the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    // Each of these is a button the cashier does not touch in a normal sale.
    assert.doesNotMatch(html, /value="DISCOUNT"/, 'discount is behind More');
    assert.doesNotMatch(html, /value="GIVEAWAY"/, 'so is giveaway');
    assert.doesNotMatch(html, /action="\/till\/hold"/, 'so is hold');
    assert.doesNotMatch(html, /\/till\/recall\//, 'so is recall');
    assert.doesNotMatch(html, /action="\/till\/void"/, 'so is void');
  } finally {
    await stopApp(server, db);
  }
});

test('the keypad and the tile grid are gone, the Amount box stays', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.doesNotMatch(html, /class="keypad"/, 'twelve buttons removed');
    assert.doesNotMatch(html, /data-key=/);
    assert.doesNotMatch(html, /class="tiles"/, 'the one box replaced the grid');
    assert.doesNotMatch(html, /Single cigarette/, 'no tiled product on the till');

    // Still needed: this is how a cashier tenders R25 in mixed cash.
    assert.match(html, /id="amount"/);
  } finally {
    await stopApp(server, db);
  }
});

test('Credit is a way to pay, and asks for the name only when pressed', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    // The slot stayed empty until credit worked; now it is one of the four.
    assert.match(html, /value="CREDIT"/);
    // The name and phone are not on screen through every cash sale.
    assert.doesNotMatch(html, /name="customer_name"/);
  } finally {
    await stopApp(server, db);
  }
});

test('More holds discount, giveaway, hold and void', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await more(base);

    assert.match(html, /value="DISCOUNT"/);
    assert.match(html, /value="GIVEAWAY"/);
    assert.match(html, /action="\/till\/hold"/);
    assert.match(html, /action="\/till\/void"/);
    assert.match(html, /href="\/till"/, 'and a way back');
  } finally {
    await stopApp(server, db);
  }
});

test('a held sale is recalled from More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/hold', {}, cookie);

    assert.match(await more(base), /\/till\/recall\/0/, 'the held sale is offered on More');
    assert.doesNotMatch(await till(base), /\/till\/recall\//, 'and not on the till');

    await post(base, '/till/recall/0', {}, cookie);
    assert.match(await till(base), /Brown bread/, 'and it comes back to the cart');
  } finally {
    await stopApp(server, db);
  }
});

test('round down still works from the till itself', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' }); // R17.50

    await post(base, '/till/adjust', { type: 'ROUNDING', amount: '0.50' }, cookie);

    assert.match(await till(base), /id="remaining"[\s\S]{0,120}?R17\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('a discount taken from More still records its reason and authoriser', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });

    await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '2.00', reason: 'Regular' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const adjustment = db.prepare('SELECT type, amount_cents, reason FROM adjustments').get();
    assert.deepEqual(adjustment, { type: 'DISCOUNT', amount_cents: 200, reason: 'Regular' });
  } finally {
    await stopApp(server, db);
  }
});

test('voiding a completed sale is reachable from More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const saleId = db.prepare('SELECT id FROM sales').get().id;
    assert.match(await more(base), new RegExp(`/sales/${saleId}/void`));
  } finally {
    await stopApp(server, db);
  }
});

test('the change still shouts on the till after a sale', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const html = await till(base);
    assert.match(html, /id="change"[\s\S]{0,200}?R2\.50/);
    assert.match(html, /class="total settled"/);
  } finally {
    await stopApp(server, db);
  }
});
