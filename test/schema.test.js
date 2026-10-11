import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

test('initial migration creates the settings and users tables', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes('settings'), 'settings table missing');
  assert.ok(tables.includes('users'), 'users table missing');
  db.close();
});

test('categories table has the expected columns', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const columns = db.pragma('table_info(categories)').map((column) => column.name);
  assert.deepEqual(columns, ['id', 'name', 'default_markup_pct', 'active']);
  db.close();
});

test('products table has the expected columns', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const columns = db.pragma('table_info(products)').map((column) => column.name);
  assert.deepEqual(columns, [
    'id',
    'name',
    'name_gu',
    'name_hi',
    'category_id',
    'sell_by',
    'vat_code',
    'cost_cents',
    'price_cents',
    'pack_size',
    'parent_product_id',
    'units_per_parent',
    'tile_order',
    'active',
    'reorder_level',
  ]);
  db.close();
});

function insertProduct(db, overrides = {}) {
  const product = {
    name: 'Test product',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1000,
    parent_product_id: null,
    units_per_parent: null,
    ...overrides,
  };
  return db
    .prepare(
      `INSERT INTO products (name, sell_by, vat_code, price_cents, parent_product_id, units_per_parent)
       VALUES (@name, @sell_by, @vat_code, @price_cents, @parent_product_id, @units_per_parent)`
    )
    .run(product);
}

test('products rejects an unknown sell_by', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  assert.throws(() => insertProduct(db, { sell_by: 'BANANA' }));
  db.close();
});

test('products rejects an unknown vat_code', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  assert.throws(() => insertProduct(db, { vat_code: 'VAT' }));
  db.close();
});

test('products rejects a parent without units_per_parent', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const parent = insertProduct(db, { name: 'PS 20s' });
  assert.throws(() =>
    insertProduct(db, {
      name: 'PS single',
      parent_product_id: parent.lastInsertRowid,
      units_per_parent: null,
    })
  );
  db.close();
});

test('a product can reference another product as its parent', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const parent = insertProduct(db, { name: 'PS 20s' });
  const child = insertProduct(db, {
    name: 'PS single',
    parent_product_id: parent.lastInsertRowid,
    units_per_parent: 20,
  });
  const row = db
    .prepare('SELECT parent_product_id, units_per_parent FROM products WHERE id = ?')
    .get(child.lastInsertRowid);
  assert.deepEqual(row, {
    parent_product_id: parent.lastInsertRowid,
    units_per_parent: 20,
  });
  db.close();
});

test('product_barcodes table has the expected columns', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const columns = db.pragma('table_info(product_barcodes)').map((column) => column.name);
  assert.deepEqual(columns, ['id', 'product_id', 'barcode']);
  db.close();
});

test('two products cannot share a barcode', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const first = insertProduct(db, { name: 'Coke 2L' });
  const second = insertProduct(db, { name: 'Coke 500ml' });
  const addBarcode = db.prepare(
    'INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)'
  );

  addBarcode.run(first.lastInsertRowid, '6001234567890');
  assert.throws(() => addBarcode.run(second.lastInsertRowid, '6001234567890'));

  db.close();
});

test('one product can have two barcodes', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const product = insertProduct(db, { name: 'Brown bread' });
  const addBarcode = db.prepare(
    'INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)'
  );

  addBarcode.run(product.lastInsertRowid, '6001111111111');
  addBarcode.run(product.lastInsertRowid, '6002222222222');

  const barcodes = db
    .prepare('SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY barcode')
    .all(product.lastInsertRowid)
    .map((row) => row.barcode);
  assert.deepEqual(barcodes, ['6001111111111', '6002222222222']);

  db.close();
});

test('users rejects an unknown role', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  assert.throws(() =>
    db
      .prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)')
      .run('Test user', 'hash', 'salt', 'wizard')
  );
  db.close();
});

test('the shop categories are seeded', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const names = db.prepare('SELECT name FROM categories ORDER BY id').all().map((row) => row.name);
  assert.deepEqual(names, [
    'Bread',
    'Milk & Dairy',
    'Cooldrinks',
    'Cigarettes',
    'Maize & Rice',
    'Tinned',
    'Sweets & Snacks',
    'Fruit & Veg',
    'Spices',
    'Household',
  ]);
  db.close();
});

test('users table has the expected columns', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const columns = db.pragma('table_info(users)').map((column) => column.name);
  assert.deepEqual(columns, [
    'id',
    'name',
    'pin_hash',
    'pin_salt',
    'role',
    'language',
    'active',
  ]);
  db.close();
});
