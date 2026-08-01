import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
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

test('GET /products?q= filters the list', async () => {
  const db = freshDatabase();
  for (const name of ['Brown bread', 'Milk 1L']) {
    createProduct(db, { name, sell_by: 'EACH', vat_code: 'ZER', price_cents: 1500 });
  }
  const { server, base } = await startApp(db);

  try {
    const html = await (await fetch(`${base}/products?q=bre`)).text();

    assert.match(html, /Brown bread/);
    assert.doesNotMatch(html, /Milk 1L/);
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products lists products with price, VAT code and category', async () => {
  const db = freshDatabase();
  const categoryId = db
    .prepare('INSERT INTO categories (name) VALUES (?)')
    .run('Bread').lastInsertRowid;
  createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
    category_id: categoryId,
  });
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Brown bread/);
    assert.match(html, /R17\.50/);
    assert.match(html, /ZER/);
    assert.match(html, /Bread/);
  } finally {
    await stopApp(server, db);
  }
});
