import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode, linkChildProduct, listBarcodes } from '../src/lib/products.js';
import { importProducts } from '../src/lib/import-products.js';
import { createUser } from '../src/lib/users.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const pack = createProduct(db, { name: 'Cigarettes 20s', sell_by: 'EACH', vat_code: 'STD', price_cents: 6000, cost_cents: 4300 });
  const single = createProduct(db, { name: 'Cigarette', sell_by: 'EACH', vat_code: 'STD', price_cents: 350 });
  return { db, pack, single };
}

const refused = (error) => isRefusal(error, 'INVALID');

// Units per pack is a divisor: zero gives an infinite unit cost and text
// gives NaN, and both would reach the margin alert and the suggested price.
test('units per pack must be a whole number from 1 up', () => {
  const { db, pack, single } = shop();

  for (const units of ['0', 0, '-3', -3, '2.5', 2.5, 'abc', '', undefined, '1000000']) {
    assert.throws(() => linkChildProduct(db, single, pack, units), refused, `units ${units}`);
  }
  assert.equal(db.prepare('SELECT parent_product_id FROM products WHERE id = ?').get(single).parent_product_id, null);

  linkChildProduct(db, single, pack, '20');
  assert.equal(db.prepare('SELECT units_per_parent FROM products WHERE id = ?').get(single).units_per_parent, 20);
  db.close();
});

test('a pack that does not exist is refused in words, not by a constraint', () => {
  const { db, single } = shop();
  assert.throws(() => linkChildProduct(db, single, 9999, 20), refused);
  db.close();
});

// createProduct already refuses this; an edit that links a weighed product
// must not get round it.
test('a weighed product cannot be linked to a pack', () => {
  const { db, pack } = shop();
  const mince = createProduct(db, { name: 'Mince', sell_by: 'WEIGHT', vat_code: 'STD', price_cents: 9000 });
  assert.throws(() => linkChildProduct(db, mince, pack, 20), refused);
  db.close();
});

// The till treats only an all-digit entry as a barcode, so anything else
// saved as one could never be scanned. Short codes are real: the shop keys
// its own two-digit codes for airtime.
test('a barcode is 1 to 20 digits', () => {
  const { db, single } = shop();

  for (const barcode of ['', '   ', 'ABC123', '600 111', '6001111111111\n', '1'.repeat(21), undefined]) {
    assert.throws(() => addBarcode(db, single, barcode), refused, `barcode ${JSON.stringify(barcode)}`);
  }
  addBarcode(db, single, '29');
  addBarcode(db, single, '6001234567890');
  assert.deepEqual(listBarcodes(db, single), ['29', '6001234567890']);
  db.close();
});

test('an import with an unscannable barcode is refused, naming the line', () => {
  const { db } = shop();
  assert.throws(
    () => importProducts(db, 'name,price,vat,barcode\nSalt,10.00,ZER,ABC'),
    (error) => refused(error) && error.message.startsWith('Line 2:')
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Salt'").get().n, 0);
  db.close();
});

async function startApp(db, name, pin) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await post(base, '/login', { name, pin }, '');
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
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

const productCount = (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n;

test('a product needs a name, and a blank one is refused', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    const before = productCount(db);
    const response = await post(base, '/products', { name: '   ', price: '10.00', vat_code: 'ZER', sell_by: 'EACH' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(productCount(db), before);
  } finally {
    await stopApp(server, db);
  }
});

test('a product name is saved without the spaces around it', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    await post(base, '/products', { name: '  Salt 500g ', price: '10.00', vat_code: 'ZER', sell_by: 'EACH' }, cookie);
    assert.ok(db.prepare("SELECT 1 FROM products WHERE name = 'Salt 500g'").get());
  } finally {
    await stopApp(server, db);
  }
});

test('sold-by must be each or weight, refused in words', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    const before = productCount(db);
    const response = await post(base, '/products', { name: 'Salt', price: '10.00', vat_code: 'ZER', sell_by: 'LITRE' }, cookie);
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /constraint/i);
    assert.equal(productCount(db), before);
  } finally {
    await stopApp(server, db);
  }
});

test('quick-add with no barcode, or a blank name, makes nothing', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    const before = productCount(db);
    const noBarcode = await post(base, '/products/quick-add', { barcode: '', name: 'Samp', price: '22.00', vat_code: 'ZER' }, cookie);
    assert.equal(noBarcode.status, 400);
    const noName = await post(base, '/products/quick-add', { barcode: '6009999999999', name: '', price: '22.00', vat_code: 'ZER' }, cookie);
    assert.equal(noName.status, 400);
    assert.equal(productCount(db), before);
  } finally {
    await stopApp(server, db);
  }
});

test('a zero units-per-pack on the edit form is refused and nothing changes', async () => {
  const { db, pack, single } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    const response = await post(
      base,
      `/products/${single}`,
      { name: 'Cigarette', price: '3.50', vat_code: 'STD', sell_by: 'EACH', parent_product_id: String(pack), units_per_parent: '0' },
      cookie
    );
    assert.equal(response.status, 400);
    assert.equal(db.prepare('SELECT parent_product_id FROM products WHERE id = ?').get(single).parent_product_id, null);
  } finally {
    await stopApp(server, db);
  }
});
