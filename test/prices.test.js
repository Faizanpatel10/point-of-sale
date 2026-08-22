import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { changeProductPrice, priceHistory } from '../src/lib/prices.js';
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
  const milk = createProduct(db, { name: 'Milk 1L', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2200 });
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return { db, bread, milk, owner, manager, cashier };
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

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const priceOf = (db, id) => db.prepare('SELECT price_cents FROM products WHERE id = ?').get(id).price_cents;

test('price_history keeps both prices, who and when', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);

  const columns = db.pragma('table_info(price_history)').map((column) => column.name);
  assert.deepEqual(columns, [
    'id',
    'product_id',
    'old_price_cents',
    'new_price_cents',
    'reason',
    'changed_at',
    'user_id',
  ]);
  db.close();
});

test('changeProductPrice moves the price and writes the history in one go', () => {
  const { db, bread, owner } = shop();

  changeProductPrice(db, bread, 1950, owner);

  assert.equal(priceOf(db, bread), 1950);
  const row = db.prepare('SELECT product_id, old_price_cents, new_price_cents, user_id FROM price_history').get();
  assert.deepEqual(row, {
    product_id: bread,
    old_price_cents: 1750,
    new_price_cents: 1950,
    user_id: owner,
  });
  assert.match(db.prepare('SELECT changed_at FROM price_history').get().changed_at, /^\d{4}-\d{2}-\d{2}T/);
});

test('saving the same price records nothing', () => {
  const { db, bread, owner } = shop();

  changeProductPrice(db, bread, 1750, owner);

  // Nothing changed, so there is nothing to explain later. A row here would
  // make the history noisy exactly where it needs to be readable.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
});

test('a price change that fails leaves neither the price nor a history row', () => {
  const { db, bread } = shop();

  // No such user: the foreign key refuses the history row, and the price must
  // not move on its own.
  assert.throws(() => changeProductPrice(db, bread, 1950, 9999), /FOREIGN KEY constraint failed/);

  assert.equal(priceOf(db, bread), 1750);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
});

test('priceHistory reads back newest first', () => {
  const { db, bread, owner } = shop();

  changeProductPrice(db, bread, 1800, owner);
  changeProductPrice(db, bread, 1900, owner);

  const history = priceHistory(db, bread);
  assert.deepEqual(
    history.map((row) => [row.old_price_cents, row.new_price_cents]),
    [
      [1800, 1900],
      [1750, 1800],
    ]
  );
});

test('the owner opens the price screen and finds a product by name', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const response = await fetch(`${base}/prices?q=bread`, { headers: { cookie } });
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Brown bread/);
    assert.match(html, /value="17\.50"/, 'the price is there to be changed');
    assert.doesNotMatch(html, /Milk 1L/, 'only what was searched for');
  } finally {
    await stopApp(server, db);
  }
});

test('the owner changes a price and the till sells at the new one', async () => {
  const { db, bread, owner } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');

    const saved = await post(base, `/prices/${bread}`, { price: '19.50' }, cookie);
    assert.equal(saved.status, 302);
    assert.equal(priceOf(db, bread), 1950);

    const row = db.prepare('SELECT old_price_cents, new_price_cents, user_id FROM price_history').get();
    assert.deepEqual(row, { old_price_cents: 1750, new_price_cents: 1950, user_id: owner });

    // The point of the whole screen: the next scan rings up the new price.
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    assert.match(
      await (await fetch(`${base}/till`, { headers: { cookie } })).text(),
      /id="total"[\s\S]{0,80}?R19\.50/
    );
  } finally {
    await stopApp(server, db);
  }
});

test('a manager cannot change a shelf price', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    // Shelf prices are the shop's margin, and the owner sets them.
    const cookie = await signIn(base, 'Mo', '9999');

    assert.equal((await fetch(`${base}/prices`, { headers: { cookie } })).status, 403);
    assert.equal((await post(base, `/prices/${bread}`, { price: '5.00' }, cookie)).status, 403);
    assert.equal(priceOf(db, bread), 1750);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot either, and a signed-out visitor is sent to sign in', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    assert.equal((await fetch(`${base}/prices`, { headers: { cookie } })).status, 403);
    assert.equal((await post(base, `/prices/${bread}`, { price: '5.00' }, cookie)).status, 403);

    const anonymous = await fetch(`${base}/prices`, { redirect: 'manual' });
    assert.equal(anonymous.status, 302);
    assert.equal(anonymous.headers.get('location'), '/login');
    assert.equal((await post(base, `/prices/${bread}`, { price: '5.00' })).status, 302);

    assert.equal(priceOf(db, bread), 1750);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable or zero price is refused and nothing moves', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');

    for (const price of ['abc', '0', '-5.00', '']) {
      const response = await post(base, `/prices/${bread}`, { price }, cookie);
      assert.equal(response.status, 400, `"${price}" must be refused`);
    }

    assert.equal(priceOf(db, bread), 1750);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('the price screen shows what a price used to be', async () => {
  const { db, bread, owner } = shop();
  changeProductPrice(db, bread, 1600, owner);
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const html = await (await fetch(`${base}/prices?q=bread`, { headers: { cookie } })).text();

    assert.match(html, /R17\.50/, 'what it was before the change');
  } finally {
    await stopApp(server, db);
  }
});

test('the till offers the price screen to the owner only', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const ownerCookie = await signIn(base, 'Ayesha', '1234');
    const cashierCookie = await signIn(base, 'Suraya', '1111');

    const forOwner = await (await fetch(`${base}/till`, { headers: { cookie: ownerCookie } })).text();
    const forCashier = await (await fetch(`${base}/till`, { headers: { cookie: cashierCookie } })).text();

    assert.match(forOwner, /href="\/prices"/, 'one tap from the till');
    // A link that only ever refuses teaches the cashier to distrust the screen.
    assert.doesNotMatch(forCashier, /href="\/prices"/);
  } finally {
    await stopApp(server, db);
  }
});
