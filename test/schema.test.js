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
