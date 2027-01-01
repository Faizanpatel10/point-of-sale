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
  const fields = { barcode: '6009999999999', name: 'Retired cooldrink', cost: '0.00', vat_code: 'STD' };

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

// The same second door, for the name and the cost: the edit form is for
// managers, and the cost is what profit is worked out from.
test('a cashier bringing a product back cannot rename it or change its cost', async () => {
  const db = freshDatabase();
  const id = createProduct(db, { name: 'Retired cooldrink', sell_by: 'EACH', vat_code: 'STD', price_cents: 1500, cost_cents: 1100 });
  addBarcode(db, id, '6009999999999');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base, cookie } = await startApp(db);
  const fields = { barcode: '6009999999999', name: 'Retired cooldrink', cost: '11.00', price: '15.00', vat_code: 'STD' };
  const row = () => db.prepare('SELECT name, cost_cents, active FROM products').get();

  try {
    const renamed = await quickAdd(base, { ...fields, name: 'Something else' }, cookie);
    assert.equal(renamed.status, 400);
    assert.match(await renamed.text(), /A cashier cannot change the name or cost/);
    assert.deepEqual({ ...row() }, { name: 'Retired cooldrink', cost_cents: 1100, active: 0 });

    const cheaper = await quickAdd(base, { ...fields, cost: '1.00' }, cookie);
    assert.equal(cheaper.status, 400);
    assert.deepEqual({ ...row() }, { name: 'Retired cooldrink', cost_cents: 1100, active: 0 });

    const same = await quickAdd(base, fields, cookie);
    assert.equal(same.status, 302);
    assert.deepEqual({ ...row() }, { name: 'Retired cooldrink', cost_cents: 1100, active: 1 });
  } finally {
    await stopApp(server, db);
  }
});

test('a manager bringing a product back can still correct its name and cost', async () => {
  const db = freshDatabase();
  const id = createProduct(db, { name: 'Retired cooldrink', sell_by: 'EACH', vat_code: 'STD', price_cents: 1500, cost_cents: 1100 });
  addBarcode(db, id, '6009999999999');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base, cookie } = await startApp(db, ['Nomsa', '2648']);

  try {
    const response = await quickAdd(
      base,
      { barcode: '6009999999999', name: 'Cooldrink 500ml', cost: '12.00', price: '15.00', vat_code: 'STD' },
      cookie
    );
    assert.equal(response.status, 302);
    assert.deepEqual({ ...db.prepare('SELECT name, cost_cents, active FROM products').get() }, { name: 'Cooldrink 500ml', cost_cents: 1200, active: 1 });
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
    assert.doesNotMatch(html, /vat_code|VAT/);
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/quick-add saves a product without a VAT choice', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await quickAdd(
      base,
      { barcode: '6001234567890', name: 'Unclassified item', cost: '', price: '10.00' },
      cookie
    );

    assert.equal(response.status, 302);
    assert.equal(db.prepare('SELECT vat_code FROM products').get().vat_code, 'ZER');
  } finally {
    await stopApp(server, db);
  }
});

// Bringing a product back at the till shows name, cost and price only. Saving
// that form must not quietly rewrite the fields it never showed: a weighed
// product turned into a per-item one would read its grams as units, and the
// category and translated names would be gone.
test('bringing a retired product back keeps what the form never showed', async () => {
  const db = freshDatabase();
  db.prepare("INSERT INTO categories (name) VALUES ('Fruit and veg')").run();
  const categoryId = db.prepare("SELECT id FROM categories WHERE name = 'Fruit and veg'").get().id;
  const id = createProduct(db, {
    name: 'Tomatoes',
    name_gu: 'ટામેટા',
    name_hi: 'टमाटर',
    category_id: categoryId,
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3550,
    cost_cents: 2000,
  });
  addBarcode(db, id, '6008888888888');
  db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
  const { server, base, cookie } = await startApp(db, ['Nomsa', '2648']);

  try {
    const response = await quickAdd(
      base,
      { barcode: '6008888888888', name: 'Tomatoes', cost: '20.00', price: '35.50' },
      cookie
    );
    assert.equal(response.status, 302);

    assert.deepEqual(
      db.prepare('SELECT name_gu, name_hi, category_id, sell_by, price_cents, active FROM products').get(),
      { name_gu: 'ટામેટા', name_hi: 'टमाटर', category_id: categoryId, sell_by: 'WEIGHT', price_cents: 3550, active: 1 }
    );
  } finally {
    await stopApp(server, db);
  }
});
