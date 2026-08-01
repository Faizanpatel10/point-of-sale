import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, listTiles } from '../src/lib/products.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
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

const unbarcoded = (db, name, tile_order = null) =>
  createProduct(db, { name, sell_by: 'EACH', vat_code: 'ZER', price_cents: 200, tile_order });

test('GET /products/tiles shows the current grid order', async () => {
  const db = freshDatabase();
  unbarcoded(db, 'Loose sweets', 2);
  unbarcoded(db, 'Single cigarette', 1);
  unbarcoded(db, 'Not on the grid');
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/tiles`);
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
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/tiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [`order_${id}`]: '3' }),
      redirect: 'manual',
    });

    assert.equal(response.status, 302);
    assert.deepEqual(
      listTiles(db).map((product) => product.name),
      ['Fresh tomatoes']
    );
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/tiles with a blank order removes a product from the grid', async () => {
  const db = freshDatabase();
  const id = unbarcoded(db, 'Seasonal mangoes', 4);
  const keep = unbarcoded(db, 'Loose sweets', 1);
  const { server, base } = await startApp(db);

  try {
    await fetch(`${base}/products/tiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ [`order_${id}`]: '', [`order_${keep}`]: '1' }),
      redirect: 'manual',
    });

    assert.deepEqual(
      listTiles(db).map((product) => product.name),
      ['Loose sweets'],
      'a cleared box takes the product off the grid'
    );
    const row = db.prepare('SELECT tile_order, active FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { tile_order: null, active: 1 }, 'the product itself is untouched');
  } finally {
    await stopApp(server, db);
  }
});
