import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode, findByBarcode, listBarcodes } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';
import { importProducts } from '../src/lib/import-products.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

const count = (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n;

test('a catalogue file becomes products with prices in cents', () => {
  const db = shop();
  const before = count(db);

  const result = importProducts(
    db,
    `name,price,vat,barcode
Brown bread,17.50,ZER,6001111111111
Milk 1L,22.00,ZER,6002222222222
`
  );

  assert.equal(result.created, 2);
  assert.equal(count(db), before + 2);
  assert.equal(findByBarcode(db, '6001111111111').price_cents, 1750);
  assert.equal(findByBarcode(db, '6002222222222').name, 'Milk 1L');
  db.close();
});

test('a weighed line and a line with no barcode both load', () => {
  const db = shop();

  importProducts(
    db,
    `name,price,vat,sell_by,barcode
Tomatoes,35.00,ZER,WEIGHT,
Open-price mealie,42.00,ZER,EACH,
`
  );

  const tomatoes = db.prepare("SELECT sell_by, price_cents FROM products WHERE name = 'Tomatoes'").get();
  assert.equal(tomatoes.sell_by, 'WEIGHT');
  assert.equal(tomatoes.price_cents, 3500);
  assert.equal(listBarcodes(db, db.prepare("SELECT id FROM products WHERE name = 'Tomatoes'").get().id).length, 0);
  db.close();
});

test('a category is matched by name, and a cost is stored in cents', () => {
  const db = shop();

  importProducts(
    db,
    `name,price,vat,category,cost
Brown bread,17.50,ZER,Bread,12.00
`
  );

  const row = db.prepare("SELECT category_id, cost_cents FROM products WHERE name = 'Brown bread'").get();
  const bread = db.prepare("SELECT id FROM categories WHERE name = 'Bread'").get();
  assert.equal(row.category_id, bread.id);
  assert.equal(row.cost_cents, 1200);
  db.close();
});

test('two barcodes on one line both ring up the same product', () => {
  const db = shop();

  importProducts(
    db,
    `name,price,vat,barcode
Coke 2L,22.00,STD,6003333333333;6004444444444
`
  );

  assert.equal(findByBarcode(db, '6003333333333').name, 'Coke 2L');
  assert.equal(findByBarcode(db, '6004444444444').id, findByBarcode(db, '6003333333333').id);
  db.close();
});

test('a name that contains a comma survives quoting', () => {
  const db = shop();

  importProducts(
    db,
    `name,price,vat
"Pilchards, 400g",18.50,STD
`
  );

  assert.ok(db.prepare("SELECT id FROM products WHERE name = 'Pilchards, 400g'").get());
  db.close();
});

test('a list needs no VAT column, and a VAT column is ignored', () => {
  const db = shop();

  importProducts(
    db,
    `name,price
Brown bread,17.50
`
  );
  importProducts(
    db,
    `name,price,vat
Mystery,9.99,STD
`
  );

  assert.equal(db.prepare("SELECT vat_code FROM products WHERE name = 'Brown bread'").get().vat_code, 'ZER');
  assert.equal(db.prepare("SELECT vat_code FROM products WHERE name = 'Mystery'").get().vat_code, 'ZER');
  db.close();
});

test('a barcode already in the shop is refused and nothing is created', () => {
  const db = shop();
  const id = createProduct(db, { name: 'Existing', sell_by: 'EACH', vat_code: 'STD', price_cents: 1000 });
  addBarcode(db, id, '6001111111111');
  const before = count(db);

  assert.throws(
    () =>
      importProducts(
        db,
        `name,price,vat,barcode
New one,5.00,STD,6001111111111
`
      ),
    /6001111111111/
  );

  assert.equal(count(db), before);
  db.close();
});

test('a bad price is refused rather than stored as zero', () => {
  const db = shop();
  const before = count(db);

  assert.throws(
    () =>
      importProducts(
        db,
        `name,price,vat
Bread,seventeen,ZER
`
      ),
    /line 2/i
  );

  assert.equal(count(db), before);
  db.close();
});

test('an unknown category is refused rather than left blank', () => {
  const db = shop();
  const before = count(db);

  assert.throws(
    () =>
      importProducts(
        db,
        `name,price,vat,category
Brown bread,17.50,ZER,Bakery
`
      ),
    /Bakery/
  );

  assert.equal(count(db), before);
  db.close();
});

test('the same barcode twice in the file is refused', () => {
  const db = shop();
  const before = count(db);

  assert.throws(
    () =>
      importProducts(
        db,
        `name,price,vat,barcode
First,5.00,STD,6001111111111
Second,6.00,STD,6001111111111
`
      ),
    /6001111111111/
  );

  assert.equal(count(db), before);
  db.close();
});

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

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

function shopWithPeople() {
  const db = shop();
  createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return db;
}

const SAMPLE = `name,price,vat,barcode
Brown bread,17.50,ZER,6001111111111
`;

test('the owner can paste a list and the products land in the shop', async () => {
  const db = shopWithPeople();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const form = await fetch(`${base}/products/import`, { headers: { cookie } });
    assert.equal(form.status, 200);
    assert.match(await form.text(), /name="csv"/);

    const response = await post(base, '/products/import', { csv: SAMPLE }, cookie);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/products');
    assert.equal(findByBarcode(db, '6001111111111').price_cents, 1750);
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier and a manager are turned away from the list load', async () => {
  const db = shopWithPeople();
  const { server, base } = await startApp(db);

  try {
    for (const [name, pin] of [
      ['Suraya', '1111'],
      ['Mo', '9999'],
    ]) {
      const cookie = await signIn(base, name, pin);
      const get = await fetch(`${base}/products/import`, { headers: { cookie } });
      assert.equal(get.status, 403, `${name} must not see the form`);

      const posted = await post(base, '/products/import', { csv: SAMPLE }, cookie);
      assert.equal(posted.status, 403, `${name} must not load the list`);
    }

    assert.equal(count(db), 0);
  } finally {
    await stopApp(server, db);
  }
});
