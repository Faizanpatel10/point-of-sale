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

test('GET /products hides deactivated products unless asked', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Retired biscuits',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1200,
  });
  createProduct(db, { name: 'Fresh milk', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2000 });
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base } = await startApp(db);

  try {
    const withoutFilter = await (await fetch(`${base}/products`)).text();
    assert.doesNotMatch(withoutFilter, /Retired biscuits/);
    assert.match(withoutFilter, /Fresh milk/);

    const withFilter = await (await fetch(`${base}/products?deactivated=1`)).text();
    assert.match(withFilter, /Retired biscuits/);
    assert.match(withFilter, /Fresh milk/, 'active products stay visible alongside');
    assert.match(withFilter, /reactivate/i, 'a deactivated row offers reactivation');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id/reactivate brings a product back', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Seasonal mangoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 4500,
  });
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/${id}/reactivate`, {
      method: 'POST',
      redirect: 'manual',
    });

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT name, price_cents, active FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { name: 'Seasonal mangoes', price_cents: 4500, active: 1 });
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products/:id/edit prefills the form', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Tomatoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3500,
  });
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/${id}/edit`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /value="Tomatoes"/);
    assert.match(html, /value="35\.00"/);
    assert.match(html, /Price per kg/, 'a weighed product prices per kilogram');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id updates the product', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Sugar 2kg',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 3999,
    cost_cents: 3100,
  });
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        name: 'Sugar 2kg',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '42.50',
        cost: '31.00',
      }),
      redirect: 'manual',
    });

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT price_cents, cost_cents FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { price_cents: 4250, cost_cents: 3100 });
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id/deactivate deactivates without deleting', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Discontinued',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 500,
  });
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/${id}/deactivate`, {
      method: 'POST',
      redirect: 'manual',
    });

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT name, active FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { name: 'Discontinued', active: 0 });
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products/new renders the form', async () => {
  const db = freshDatabase();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/new`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Each/);
    assert.match(html, /By weight/);
    assert.match(html, /Zero-rated/);
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products creates the product with the price in cents', async () => {
  const db = freshDatabase();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        name: 'Maize meal 5kg',
        sell_by: 'EACH',
        vat_code: 'ZER',
        price: '89.99',
        cost: '72.50',
      }),
      redirect: 'manual',
    });

    assert.equal(response.status, 302);

    const row = db
      .prepare('SELECT name, price_cents, cost_cents, vat_code FROM products')
      .get();
    assert.deepEqual(row, {
      name: 'Maize meal 5kg',
      price_cents: 8999,
      cost_cents: 7250,
      vat_code: 'ZER',
    });
  } finally {
    await stopApp(server, db);
  }
});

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
  // Bread is one of the seeded categories, so use it rather than adding a
  // second one with the same name.
  const categoryId = db.prepare('SELECT id FROM categories WHERE name = ?').get('Bread').id;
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
