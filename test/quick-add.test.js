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

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Nomsa', pin: '2648', role: 'manager' });
  return db;
}

async function startApp(db, [name, pin] = ['Suraya', '1111']) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name, pin }),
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

const quickAdd = (base, fields, cookie) =>
  fetch(`${base}/products/quick-add`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('POST /products/quick-add creates the product and its barcode together', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await quickAdd(
      base,
      {
        barcode: '6001234567890',
        name: 'Simba chips',
        cost: '8.50',
        price: '12.00',
        vat_code: 'STD',
      },
      cookie
    );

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
  const { server, base, cookie } = await startApp(db);

  try {
    await quickAdd(
      base,
      {
        barcode: '6001234567890',
        name: 'Duplicate attempt',
        cost: '1.00',
        price: '2.00',
        vat_code: 'STD',
      },
      cookie
    );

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
  const { server, base, cookie } = await startApp(db, ['Nomsa', '2648']);

  try {
    const form = await (
      await fetch(`${base}/products/quick-add?barcode=6009999999999`, { headers: { cookie } })
    ).text();
    assert.match(form, /Retired cooldrink/, 'the old details are shown');
    assert.match(form, /R15\.00/, 'the price it was retired at is shown');

    const response = await quickAdd(
      base,
      {
        barcode: '6009999999999',
        name: 'Retired cooldrink',
        cost: '11.00',
        price: '18.50',
        vat_code: 'STD',
      },
      cookie
    );

    assert.equal(response.status, 302);

    const rows = db.prepare('SELECT id, name, price_cents, active FROM products').all();
    assert.equal(rows.length, 1, 'no duplicate product is created');
    assert.deepEqual(rows[0], {
      id,
      name: 'Retired cooldrink',
      price_cents: 1850,
      active: 1,
    });

    // The same trail the prices screen leaves, so a new shelf price never
    // appears with nobody's name on it.
    const history = db.prepare('SELECT old_price_cents, new_price_cents, user_id FROM price_history').all();
    const nomsa = db.prepare("SELECT id FROM users WHERE name = 'Nomsa'").get().id;
    assert.deepEqual(history, [{ old_price_cents: 1500, new_price_cents: 1850, user_id: nomsa }]);
  } finally {
    await stopApp(server, db);
  }
});

// The edit form refuses a cashier's price change. Bringing a retired product
// back was a second door to the same change, with no record of it.
test('a cashier brings a product back at its old price, but cannot change the price doing it', async () => {
  const db = freshDatabase();
  const id = createProduct(db, { name: 'Retired cooldrink', sell_by: 'EACH', vat_code: 'STD', price_cents: 1500 });
  addBarcode(db, id, '6009999999999');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base, cookie } = await startApp(db);
  const fields = { barcode: '6009999999999', name: 'Retired cooldrink', cost: '11.00', vat_code: 'STD' };

  try {
    const refused = await quickAdd(base, { ...fields, price: '9.00' }, cookie);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /A cashier cannot change the price/);
    assert.deepEqual(db.prepare('SELECT price_cents, active FROM products').get(), { price_cents: 1500, active: 0 });

    const same = await quickAdd(base, { ...fields, price: '15.00' }, cookie);
    assert.equal(same.status, 302);
    assert.deepEqual(db.prepare('SELECT price_cents, active FROM products').get(), { price_cents: 1500, active: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products/quick-add offers a four-field form for the scanned barcode', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await fetch(`${base}/products/quick-add?barcode=6001234567890`, {
      headers: { cookie },
    });
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /6001234567890/, 'the scanned barcode is carried into the form');
    assert.match(html, /name="name"/);
    assert.match(html, /name="price"/);
    assert.match(html, /name="cost"/);
    assert.match(html, /name="vat_code"/);
    const vatStart = html.indexOf('<select name="vat_code"');
    const vat = html.slice(vatStart, html.indexOf('</select>', vatStart));
    assert.match(vat, /required/);
    assert.match(vat, /<option value="" selected>[\s\S]*Choose VAT/, 'quick add does not guess VAT');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/quick-add refuses a product without a VAT choice', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await quickAdd(
      base,
      { barcode: '6001234567890', name: 'Unclassified item', cost: '', price: '10.00' },
      cookie
    );

    assert.equal(response.status, 400);
    assert.match(await response.text(), /Choose the product(?:'|&#39;)s VAT code/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});
