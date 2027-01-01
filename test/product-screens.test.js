import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import {
  createProduct,
  linkChildProduct,
  costPerChildUnit,
  addBarcode,
  findByBarcode,
} from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'manager' });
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

const get = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie } });

const postForm = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

const editProduct = (base, id, fields, cookie) =>
  postForm(
    base,
    `/products/${id}`,
    {
      name: 'PS single',
      sell_by: 'EACH',
      vat_code: 'STD',
      price: '3.50',
      cost: '0',
      ...fields,
    },
    cookie
  );

function packAndSingle(db) {
  const pack = createProduct(db, {
    name: 'PS 20s',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 5500,
    cost_cents: 4300,
  });
  const single = createProduct(db, {
    name: 'PS single',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 350,
  });
  return { pack, single };
}

test('the edit form offers a parent pack and a units field', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/${single}/edit`, cookie)).text();

    assert.match(html, /name="parent_product_id"/);
    assert.match(html, /name="units_per_parent"/);

    // Scoped to the parent dropdown: category ids share the same small numbers
    // as product ids, so searching the whole page would match either list.
    const start = html.indexOf('id="parent-select"');
    const parentSelect = html.slice(start, html.indexOf('</select>', start));

    assert.match(parentSelect, new RegExp(`value="${pack}"`), 'the pack is offered as a parent');
    assert.doesNotMatch(
      parentSelect,
      new RegExp(`value="${single}"`),
      'a product is not offered as its own parent'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id links a single to its pack', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await editProduct(base, single, {
      parent_product_id: String(pack),
      units_per_parent: '20',
    }, cookie);

    assert.equal(response.status, 302);
    const row = db
      .prepare('SELECT parent_product_id, units_per_parent FROM products WHERE id = ?')
      .get(single);
    assert.deepEqual(row, { parent_product_id: pack, units_per_parent: 20 });
    assert.equal(costPerChildUnit(db, single), 215, '4300c over 20 units');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id with no parent clears an existing link', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  linkChildProduct(db, single, pack, 20);
  const { server, base, cookie } = await startApp(db);

  try {
    await editProduct(base, single, { parent_product_id: '', units_per_parent: '' }, cookie);

    const row = db
      .prepare('SELECT parent_product_id, units_per_parent FROM products WHERE id = ?')
      .get(single);
    assert.deepEqual(row, { parent_product_id: null, units_per_parent: null });
  } finally {
    await stopApp(server, db);
  }
});

test('the form cannot build a two-level pack chain', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  linkChildProduct(db, single, pack, 20);
  const third = createProduct(db, {
    name: 'PS puff',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 50,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await editProduct(base, third, {
      name: 'PS puff',
      parent_product_id: String(single),
      units_per_parent: '10',
    }, cookie);

    assert.notEqual(response.status, 302, 'the depth guard is not bypassed by the form');
    const row = db.prepare('SELECT parent_product_id FROM products WHERE id = ?').get(third);
    assert.equal(row.parent_product_id, null);
  } finally {
    await stopApp(server, db);
  }
});

test('the product list shows cost per unit for a linked product', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  linkChildProduct(db, single, pack, 20);
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products`, cookie)).text();

    assert.match(html, /R2\.15/, 'cost per broken-out unit is shown');
  } finally {
    await stopApp(server, db);
  }
});

test('the product list shows the cost entered on an ordinary product', async () => {
  const db = freshDatabase();
  createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
    cost_cents: 1400,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products`, cookie)).text();

    assert.match(html, /R14\.00/, 'the cost typed on the product form is visible on the list');
  } finally {
    await stopApp(server, db);
  }
});

// The person entering stock is a shopkeeper, not a developer: the pack field
// has to read as a question they can answer without knowing the jargon.
// Everything below the fold on the form, and the marker that opens it.
const MORE = /<details([^>]*)>/;

test('a new product form shows only the four fields that matter, with the rest folded away', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/new`, cookie)).text();

    const details = html.match(MORE);
    assert.ok(details, 'there is a More options section');
    assert.doesNotMatch(details[1], /open/, 'closed for a product with nothing filled in');

    // The four everyday fields are above it.
    const fold = html.indexOf('<details');
    const above = html.slice(0, fold);
    for (const field of ['name="name"', 'name="price"', 'name="barcode"']) {
      assert.ok(above.includes(field), `${field} is shown by default`);
    }
    assert.equal(above.includes('name="vat_code"'), false, 'the form does not ask for VAT');
    const price = above.match(/<input[^>]*id="product-price"[^>]*>/)?.[0] ?? '';
    assert.match(price, /value=""/, 'a new price box is empty and ready to type in');

    // The occasional ones are below it.
    const below = html.slice(fold);
    for (const field of ['name="cost"', 'name="category_id"', 'name="sell_by"', 'name="parent_product_id"', 'name="units_per_parent"']) {
      assert.ok(below.includes(field), `${field} is behind More options`);
    }
  } finally {
    await stopApp(server, db);
  }
});

test('a new product saves without a VAT choice', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(
      base,
      '/products',
      { name: 'Unclassified item', price: '10.00', barcode: '', sell_by: 'EACH' },
      cookie
    );

    assert.equal(response.status, 302);
    assert.equal(db.prepare('SELECT vat_code FROM products').get().vat_code, 'ZER');
  } finally {
    await stopApp(server, db);
  }
});

test('the section is already open when one of its fields has something in it', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Sugar 2kg',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 3999,
    cost_cents: 3100,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/${id}/edit`, cookie)).text();

    // A cost was entered once. Hiding it would make it look like there is none.
    assert.match(html.match(MORE)[1], /open/);
  } finally {
    await stopApp(server, db);
  }
});

test('a weighed product opens the section, since Sold by lives there', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Tomatoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3875,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    assert.match((await (await get(base, `/products/${id}/edit`, cookie)).text()).match(MORE)[1], /open/);
  } finally {
    await stopApp(server, db);
  }
});

test('a plain product with nothing extra keeps the section closed when edited', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Airtime',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 500,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    assert.doesNotMatch((await (await get(base, `/products/${id}/edit`, cookie)).text()).match(MORE)[1], /open/);
  } finally {
    await stopApp(server, db);
  }
});

test('a validation error opens the section so the cause is visible', async () => {
  const db = freshDatabase();
  const { pack, single } = packAndSingle(db);
  linkChildProduct(db, single, pack, 20);
  const third = createProduct(db, { name: 'PS puff', sell_by: 'EACH', vat_code: 'STD', price_cents: 50 });
  const { server, base, cookie } = await startApp(db);

  try {
    // Rejected for a two-level chain, and the field that caused it is folded
    // away by default.
    const response = await editProduct(base, third, {
      name: 'PS puff',
      parent_product_id: String(single),
      units_per_parent: '10',
    }, cookie);

    assert.equal(response.status, 400);
    assert.match((await response.text()).match(MORE)[1], /open/);
  } finally {
    await stopApp(server, db);
  }
});

test('the form saves correctly with the section left collapsed', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    // Exactly what a browser posts when More options is never opened: the
    // fields are still in the form and still submitted, at their defaults.
    const response = await postForm(base, `/products`, {
        name: 'Salt 500g',
        price: '12.99',
        barcode: '6001234500001',
        sell_by: 'EACH',
        cost: '',
        category_id: '',
        parent_product_id: '',
        units_per_parent: '',
      }, cookie);

    assert.equal(response.status, 302);
    const row = db
      .prepare('SELECT name, price_cents, cost_cents, vat_code, sell_by, category_id, parent_product_id FROM products')
      .get();
    assert.deepEqual(row, {
      name: 'Salt 500g',
      price_cents: 1299,
      cost_cents: 0,
      vat_code: 'ZER',
      sell_by: 'EACH',
      category_id: null,
      parent_product_id: null,
    });
    assert.equal(findByBarcode(db, '6001234500001')?.name, 'Salt 500g', 'and the barcode saved');
  } finally {
    await stopApp(server, db);
  }
});

test('the form asks about pack breaking in plain words', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/new`, cookie)).text();

    assert.match(html, /Is this sold out of a bigger pack\?/);
    assert.match(html, /No, this is a whole item/);
    assert.match(html, /a single cigarette sold out of a pack of 20/, 'with a worked example');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products saves the barcode typed on the new product form', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products`, {
        name: 'Salt 500g',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '12.99',
        cost: '0',
        barcode: '6001234567890',
      }, cookie);

    assert.equal(response.status, 302);
    const found = findByBarcode(db, '6001234567890');
    assert.equal(found?.name, 'Salt 500g', 'the new product is reachable by its barcode');
  } finally {
    await stopApp(server, db);
  }
});

test('a blank barcode field saves no barcode', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    await postForm(base, `/products`, {
        name: 'Loose sweets',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '1.00',
        cost: '0',
        barcode: '  ',
      }, cookie);

    const rows = db.prepare('SELECT COUNT(*) AS n FROM product_barcodes').get().n;
    assert.equal(rows, 0, 'an empty box must not become an empty barcode');
  } finally {
    await stopApp(server, db);
  }
});

test('the edit form lists the barcodes a product already has', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Cooldrink 500ml',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1500,
  });
  addBarcode(db, id, '6001111111111');
  addBarcode(db, id, '6002222222222');
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/${id}/edit`, cookie)).text();

    assert.match(html, /name="barcode"/, 'and a box to add another');
    assert.match(html, /6001111111111/);
    assert.match(html, /6002222222222/, 'both barcodes are shown, not just the first');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products/:id adds a second barcode without losing the first', async () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Cooldrink 500ml',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1500,
  });
  addBarcode(db, id, '6001111111111');
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products/${id}`, {
        name: 'Cooldrink 500ml',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '15.00',
        cost: '0',
        barcode: '6003333333333',
      }, cookie);

    assert.equal(response.status, 302);
    assert.equal(findByBarcode(db, '6001111111111')?.id, id, 'the old barcode still scans');
    assert.equal(findByBarcode(db, '6003333333333')?.id, id, 'and so does the new one');
  } finally {
    await stopApp(server, db);
  }
});

test('a barcode owned by another product is refused and the rest of the edit rolls back', async () => {
  const db = freshDatabase();
  const owner = createProduct(db, {
    name: 'Owner',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1000,
  });
  addBarcode(db, owner, '6009999999999');
  const other = createProduct(db, {
    name: 'Other',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 2000,
  });
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products/${other}`, {
        name: 'Other renamed',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '25.00',
        cost: '0',
        barcode: '6009999999999',
      }, cookie);

    assert.equal(response.status, 400);
    assert.equal(findByBarcode(db, '6009999999999')?.id, owner, 'the barcode keeps its owner');
    const row = db.prepare('SELECT name, price_cents FROM products WHERE id = ?').get(other);
    assert.deepEqual(
      row,
      { name: 'Other', price_cents: 2000 },
      'a refused barcode must not leave the name and price edits applied'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('the list right-aligns money and keeps the actions in one cell', async () => {
  const db = freshDatabase();
  createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products`, cookie)).text();

    assert.match(html, /class="amount"[^>]*>\s*R17\.50/, 'the price is in a right-aligned cell');

    // Edit and Deactivate share one cell so they line up down the table and
    // the spacing between them is the same on every row.
    const cell = html.match(/<td class="actions">[\s\S]*?<\/td>/);
    assert.ok(cell, 'there is an actions cell');
    assert.match(cell[0], /\/edit/, 'Edit is in it');
    assert.match(cell[0], /\/deactivate/, 'and so is Deactivate');
  } finally {
    await stopApp(server, db);
  }
});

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
  const { server, base, cookie } = await startApp(db);

  try {
    const withoutFilter = await (await get(base, `/products`, cookie)).text();
    assert.doesNotMatch(withoutFilter, /Retired biscuits/);
    assert.match(withoutFilter, /Fresh milk/);

    const withFilter = await (await get(base, `/products?deactivated=1`, cookie)).text();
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
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products/${id}/reactivate`, {}, cookie);

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT name, price_cents, active FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { name: 'Seasonal mangoes', price_cents: 4500, active: 1 });
  } finally {
    await stopApp(server, db);
  }
});

test('the edit form suggests a price at the category markup, without setting it', async () => {
  const db = freshDatabase();
  const category = db
    .prepare("INSERT INTO categories (name, default_markup_pct) VALUES ('Groceries test', 25)")
    .run().lastInsertRowid;
  const priced = createProduct(db, {
    name: 'Samp 1kg', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2000, cost_cents: 1750, category_id: category,
  });
  const noCost = createProduct(db, { name: 'Salt', sell_by: 'EACH', vat_code: 'ZER', price_cents: 900, category_id: category });
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products/${priced}/edit`, cookie)).text();
    assert.ok(html.includes('Suggested at the 25% category markup: R21.88'), '1750c + 25% = 2187.5c, half up');
    assert.match(html, /value="20\.00"/, 'the price itself is left as it is');

    const blank = await (await get(base, `/products/${noCost}/edit`, cookie)).text();
    assert.equal(blank.includes('Suggested at the'), false, 'no cost, no suggestion');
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
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await get(base, `/products/${id}/edit`, cookie);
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
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products/${id}`, {
        name: 'Sugar 2kg',
        sell_by: 'EACH',
        vat_code: 'STD',
        price: '39.99',
        cost: '32.00',
      }, cookie);

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT price_cents, cost_cents FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { price_cents: 3999, cost_cents: 3200 });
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
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products/${id}/deactivate`, {}, cookie);

    assert.equal(response.status, 302);
    const row = db.prepare('SELECT name, active FROM products WHERE id = ?').get(id);
    assert.deepEqual(row, { name: 'Discontinued', active: 0 });
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products/new renders the form', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await get(base, `/products/new`, cookie);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Each/);
    assert.match(html, /By weight/);
    assert.doesNotMatch(html, /VAT/);
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products creates the product with the price in cents', async () => {
  const db = freshDatabase();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await postForm(base, `/products`, {
        name: 'Maize meal 5kg',
        sell_by: 'EACH',
        vat_code: 'ZER',
        price: '89.99',
        cost: '72.50',
      }, cookie);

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
  const { server, base, cookie } = await startApp(db);

  try {
    const html = await (await get(base, `/products?q=bre`, cookie)).text();

    assert.match(html, /Brown bread/);
    assert.doesNotMatch(html, /Milk 1L/);
  } finally {
    await stopApp(server, db);
  }
});

test('GET /products lists products with price and category', async () => {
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
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await get(base, `/products`, cookie);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /Brown bread/);
    assert.match(html, /R17\.50/);
    assert.doesNotMatch(html, /VAT/);
    assert.match(html, /Bread/);
    assert.match(html, /href="\/till"/, 'a way back to the till');
  } finally {
    await stopApp(server, db);
  }
});
