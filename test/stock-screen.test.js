import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { stockLevel } from '../src/lib/stock.js';
import { createApp } from '../src/server.js';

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
  const tomatoes = createProduct(db, {
    name: 'Tomatoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3500,
  });
  return { db, bread, tomatoes };
}

async function startApp(db, name = 'Nomsa', pin = '2222') {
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

test('the stock list shows what is on hand, and the till can reach it', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const till = await (await get(base, '/till', cookie)).text();
    assert.match(till, /href="\/stock"/);

    const list = await get(base, '/stock', cookie);
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.match(html, /Brown bread/);
    assert.match(html, new RegExp(`/stock/${bread}`));
  } finally {
    await stopApp(server, db);
  }
});

test('receiving a delivery puts the units on the shelf', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, `/stock/${bread}`, { kind: 'receive', qty: '24' }, cookie);
    assert.equal(response.status, 302);
    assert.equal(stockLevel(db, bread), 24);
  } finally {
    await stopApp(server, db);
  }
});

test('a weighed delivery is stored in grams', async () => {
  const { db, tomatoes } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/stock/${tomatoes}`, { kind: 'receive', qty: '1.5' }, cookie);
    assert.equal(stockLevel(db, tomatoes), 1500);
  } finally {
    await stopApp(server, db);
  }
});

test('damage and personal use come off the shelf, each as itself', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/stock/${bread}`, { kind: 'receive', qty: '10' }, cookie);

    const damaged = await post(
      base,
      `/stock/${bread}`,
      { kind: 'waste', qty: '2', reason: 'Dropped' },
      cookie
    );
    assert.equal(damaged.status, 302);
    assert.equal(stockLevel(db, bread), 8);

    await post(
      base,
      `/stock/${bread}`,
      { kind: 'personal', qty: '1', reason: 'Staff lunch' },
      cookie
    );
    assert.equal(stockLevel(db, bread), 7);

    const types = db
      .prepare('SELECT type FROM stock_movements WHERE product_id = ? ORDER BY id')
      .all(bread)
      .map((row) => row.type);
    assert.deepEqual(types, ['PURCHASE', 'WASTE', 'PERSONAL']);
  } finally {
    await stopApp(server, db);
  }
});

test('a count writes the difference, not the counted number as a new total', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/stock/${bread}`, { kind: 'receive', qty: '24' }, cookie);
    const response = await post(
      base,
      `/stock/${bread}`,
      { kind: 'count', qty: '20', reason: 'Friday count' },
      cookie
    );
    assert.equal(response.status, 302);
    assert.equal(stockLevel(db, bread), 20);
    const row = db
      .prepare("SELECT type, qty_change FROM stock_movements WHERE type = 'ADJUSTMENT'")
      .get();
    assert.deepEqual(row, { type: 'ADJUSTMENT', qty_change: -4 });
  } finally {
    await stopApp(server, db);
  }
});

test('damage without a reason is refused and stock does not move', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/stock/${bread}`, { kind: 'receive', qty: '10' }, cookie);
    const response = await post(base, `/stock/${bread}`, { kind: 'waste', qty: '2', reason: '' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(stockLevel(db, bread), 10);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier can see stock but cannot receive, write off or count it', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    const page = await get(base, `/stock/${bread}`, cookie);
    assert.equal(page.status, 200);
    assert.doesNotMatch(await page.text(), /name="kind"/, 'no stock forms for a cashier');

    for (const fields of [
      { kind: 'receive', qty: '24' },
      { kind: 'waste', qty: '2', reason: 'Dropped' },
      { kind: 'personal', qty: '1', reason: 'Lunch' },
      { kind: 'count', qty: '50', reason: 'Count' },
    ]) {
      const refused = await post(base, `/stock/${bread}`, fields, cookie);
      assert.equal(refused.status, 403, fields.kind);
    }
    assert.equal(stockLevel(db, bread), 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager sets a reorder level, in kilograms for weighed goods, and can clear it', async () => {
  const { db, bread, tomatoes } = shop();
  const { server, base, cookie } = await startApp(db);
  const levelOf = (id) => db.prepare('SELECT reorder_level FROM products WHERE id = ?').get(id).reorder_level;

  try {
    const set = await post(base, `/stock/${bread}`, { kind: 'reorder', qty: '6' }, cookie);
    assert.equal(set.status, 302);
    assert.equal(levelOf(bread), 6);
    const page = await (await get(base, `/stock/${bread}`, cookie)).text();
    assert.match(page, /Order more at/);
    assert.match(page, /value="6"/);

    await post(base, `/stock/${tomatoes}`, { kind: 'reorder', qty: '2.5' }, cookie);
    assert.equal(levelOf(tomatoes), 2500);

    await post(base, `/stock/${bread}`, { kind: 'reorder', qty: '' }, cookie);
    assert.equal(levelOf(bread), null, 'blank means no reorder level');

    const bad = await post(base, `/stock/${bread}`, { kind: 'reorder', qty: 'six' }, cookie);
    assert.equal(bad.status, 400);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot change a reorder level', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    const refused = await post(base, `/stock/${bread}`, { kind: 'reorder', qty: '6' }, cookie);
    assert.equal(refused.status, 403);
    assert.equal(db.prepare('SELECT reorder_level FROM products WHERE id = ?').get(bread).reorder_level, null);
  } finally {
    await stopApp(server, db);
  }
});

test('the low-stock list is reachable from stock, shows what to order, and anyone signed in can read it', async () => {
  const { db, bread, tomatoes } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/stock/${bread}`, { kind: 'receive', qty: '3' }, cookie);
    await post(base, `/stock/${bread}`, { kind: 'reorder', qty: '5' }, cookie);
    await post(base, `/stock/${tomatoes}`, { kind: 'receive', qty: '10' }, cookie);
    await post(base, `/stock/${tomatoes}`, { kind: 'reorder', qty: '2' }, cookie);

    const list = await (await get(base, '/stock', cookie)).text();
    assert.match(list, /href="\/stock\/low"/);

    const cashier = (await post(base, '/login', { name: 'Suraya', pin: '1111' }, '')).headers
      .get('set-cookie')
      .split(';')[0];
    const response = await get(base, '/stock/low', cashier);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Brown bread/);
    assert.doesNotMatch(html, /Tomatoes/, '10 kg is well above 2 kg');
    assert.match(html, new RegExp(`href="/stock/${bread}"`));
    assert.match(html, /data-print/);
    assert.match(html, /<script src="\/app\.js"/);
  } finally {
    await stopApp(server, db);
  }
});

test('stock is not open to someone who has not signed in', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const list = await fetch(`${base}/stock`, { redirect: 'manual' });
    assert.equal(list.status, 302);
    assert.equal(list.headers.get('location'), '/login');

    const posted = await post(base, `/stock/${bread}`, { kind: 'receive', qty: '24' }, '');
    assert.equal(posted.status, 302);
    assert.equal(stockLevel(db, bread), 0);
  } finally {
    await stopApp(server, db);
  }
});
