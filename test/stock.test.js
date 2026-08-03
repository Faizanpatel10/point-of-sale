import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function migrated() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

function insertUser(db) {
  return db
    .prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)')
    .run('Stock user', 'hash', 'salt', 'owner').lastInsertRowid;
}

function insertProduct(db, name = 'Brown bread') {
  return db
    .prepare('INSERT INTO products (name, sell_by, vat_code, price_cents) VALUES (?, ?, ?, ?)')
    .run(name, 'EACH', 'ZER', 1750).lastInsertRowid;
}

function move(db, productId, userId, overrides = {}) {
  const movement = {
    product_id: productId,
    type: 'PURCHASE',
    qty_change: 10,
    reference: null,
    reason: null,
    datetime: '2026-08-03T21:30:00.000Z',
    user_id: userId,
    ...overrides,
  };
  return db
    .prepare(
      `INSERT INTO stock_movements
         (product_id, type, qty_change, reference, reason, datetime, user_id)
       VALUES
         (@product_id, @type, @qty_change, @reference, @reason, @datetime, @user_id)`
    )
    .run(movement).lastInsertRowid;
}

test('stock_movements table has the expected columns', () => {
  const db = migrated();
  const columns = db.pragma('table_info(stock_movements)').map((column) => column.name);
  assert.deepEqual(columns, [
    'id',
    'product_id',
    'type',
    'qty_change',
    'reference',
    'reason',
    'datetime',
    'user_id',
  ]);
  db.close();
});

// Matched on the message: a bare assert.throws would be satisfied by
// "no such table" and would pass before the migration existed.
test('stock_movements rejects a movement type that is not one of the six', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);
  assert.throws(() => move(db, product, user, { type: 'SHRINKAGE' }), /CHECK constraint failed/);
  db.close();
});

test('a movement out of stock is stored as a negative quantity', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  move(db, product, user, { type: 'SALE', qty_change: -3, reference: '0001' });

  const row = db
    .prepare('SELECT type, qty_change, reference FROM stock_movements WHERE product_id = ?')
    .get(product);
  assert.deepEqual(row, { type: 'SALE', qty_change: -3, reference: '0001' });
  db.close();
});
