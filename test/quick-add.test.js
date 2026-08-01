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
