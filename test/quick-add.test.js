import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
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

const quickAdd = (base, fields) =>
  fetch(`${base}/products/quick-add`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('POST /products/quick-add creates the product and its barcode together', async () => {
  const db = freshDatabase();
  const { server, base } = await startApp(db);

  try {
    const response = await quickAdd(base, {
      barcode: '6001234567890',
      name: 'Simba chips',
      cost: '8.50',
      price: '12.00',
      vat_code: 'STD',
    });

    assert.equal(response.status, 302);

    const product = db.prepare('SELECT * FROM products').get();
    assert.equal(product.name, 'Simba chips');
    assert.equal(product.price_cents, 1200);
    assert.equal(product.cost_cents, 850);
    assert.equal(product.sell_by, 'EACH', 'a scanned item defaults to being sold each');
    assert.equal(product.active, 1);

    const barcode = db.prepare('SELECT barcode, product_id FROM product_barcodes').get();
    assert.deepEqual(barcode, { barcode: '6001234567890', product_id: product.id });
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/quick-add leaves nothing behind when the barcode insert fails', async () => {
  const db = freshDatabase();
  const owner = createProduct(db, {
    name: 'Already owns it',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 999,
  });
  addBarcode(db, owner, '6001234567890');
  const { server, base } = await startApp(db);

  try {
    await quickAdd(base, {
      barcode: '6001234567890',
      name: 'Duplicate attempt',
      cost: '1.00',
      price: '2.00',
      vat_code: 'STD',
    });

    const names = db.prepare('SELECT name FROM products ORDER BY name').all().map((r) => r.name);
    assert.deepEqual(names, ['Already owns it'], 'no orphaned product row is created');
    const count = db.prepare('SELECT COUNT(*) AS n FROM product_barcodes').get().n;
    assert.equal(count, 1);
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/quick-add reactivates a deactivated product at the confirmed price', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Retired cooldrink',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1500,
  });
  addBarcode(db, id, '6009999999999');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base } = await startApp(db);

  try {
    const form = await (await fetch(`${base}/products/quick-add?barcode=6009999999999`)).text();
    assert.match(form, /Retired cooldrink/, 'the old details are shown');
    assert.match(form, /R15\.00/, 'the price it was retired at is shown');

    const response = await quickAdd(base, {
      barcode: '6009999999999',
      name: 'Retired cooldrink',
      cost: '11.00',
      price: '18.50',
      vat_code: 'STD',
    });

    assert.equal(response.status, 302);

    const rows = db.prepare('SELECT id, name, price_cents, active FROM products').all();
    assert.equal(rows.length, 1, 'no duplicate product is created');
    assert.deepEqual(rows[0], {
      id,
      name: 'Retired cooldrink',
      price_cents: 1850,
      active: 1,
    });
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products/quick-add offers a four-field form for the scanned barcode', async () => {
  const db = freshDatabase();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/quick-add?barcode=6001234567890`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /6001234567890/, 'the scanned barcode is carried into the form');
    assert.match(html, /name="name"/);
    assert.match(html, /name="price"/);
    assert.match(html, /name="cost"/);
    assert.match(html, /name="vat_code"/);
  } finally {
    await stopApp(server, db);
  }
});
