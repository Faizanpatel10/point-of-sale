import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, listTiles } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return db;
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const unbarcoded = (db, name, tile_order = null) =>
  createProduct(db, { name, sell_by: 'EACH', vat_code: 'ZER', price_cents: 200, tile_order });

const postTiles = (base, fields, cookie) =>
  fetch(`${base}/products/tiles`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('GET /products/tiles shows the current grid order', async () => {
  const db = freshDatabase();
  unbarcoded(db, 'Loose sweets', 2);
  unbarcoded(db, 'Single cigarette', 1);
  unbarcoded(db, 'Not on the grid');
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/tiles`, { headers: { cookie } });
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Single cigarette/);
    assert.match(html, /Loose sweets/);
    assert.match(html, /Not on the grid/, 'products without a tile can be added to the grid');
    assert.ok(
      html.indexOf('Single cigarette') < html.indexOf('Loose sweets'),
      'the grid preview follows tile_order, not name'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/tiles puts a product on the grid', async () => {
  const db = freshDatabase();
  const id = unbarcoded(db, 'Fresh tomatoes');
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postTiles(base, { [`order_${id}`]: '3' }, cookie);

    assert.equal(response.status, 302);
    assert.deepEqual(
      listTiles(db).map((product) => product.name),
      ['Fresh tomatoes']
    );
  } finally {
    await stopApp(server, db);
  }
});

// The box is type="number", but the server took whatever arrived and SQLite
// stored "abc" as text in an INTEGER column, which then sorted after every
// real position.
test('POST /products/tiles refuses a position that is not a whole number from 1, and saves nothing', async () => {
  const db = freshDatabase();
  const kept = unbarcoded(db, 'Loose sweets', 2);
  const id = unbarcoded(db, 'Fresh tomatoes', 1);
  const { server, base, cookie } = await startApp(db);

  try {
    for (const typed of ['abc', '0', '2.5', '-1']) {
      const response = await postTiles(base, { [`order_${kept}`]: '5', [`order_${id}`]: typed }, cookie);
      assert.equal(response.status, 400, typed);
      assert.match(await response.text(), /whole number from 1/, typed);
    }
    assert.deepEqual(
      db.prepare('SELECT tile_order FROM products ORDER BY id').all().map((row) => row.tile_order),
      [2, 1],
      'neither position moved'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/tiles with a blank order removes a product from the grid', async () => {
  const db = freshDatabase();
  const id = unbarcoded(db, 'Fresh tomatoes', 1);
  const { server, base, cookie } = await startApp(db);

  try {
    await postTiles(base, { [`order_${id}`]: '' }, cookie);

    assert.equal(listTiles(db).length, 0);
  } finally {
    await stopApp(server, db);
  }
});
