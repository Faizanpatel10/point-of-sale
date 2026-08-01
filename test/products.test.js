import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

test('createProduct returns the new id', () => {
  const db = freshDatabase();

  const id = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });

  const row = db.prepare('SELECT name, price_cents, vat_code FROM products WHERE id = ?').get(id);
  assert.deepEqual(row, { name: 'Brown bread', price_cents: 1750, vat_code: 'ZER' });

  db.close();
});

test('createProduct rejects a missing price', () => {
  const db = freshDatabase();

  assert.throws(() =>
    createProduct(db, { name: 'Mystery item', sell_by: 'EACH', vat_code: 'STD' })
  );

  db.close();
});
