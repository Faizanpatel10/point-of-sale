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

const columnsOf = (db, table) => db.pragma(`table_info(${table})`).map((column) => column.name);

function insertUser(db, name = 'Till user') {
  return db
    .prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)')
    .run(name, 'hash', 'salt', 'cashier').lastInsertRowid;
}

function insertProduct(db, name = 'Brown bread') {
  return db
    .prepare('INSERT INTO products (name, sell_by, vat_code, price_cents) VALUES (?, ?, ?, ?)')
    .run(name, 'EACH', 'ZER', 1750).lastInsertRowid;
}

function insertSale(db, overrides = {}) {
  const sale = {
    sale_number: '0001',
    user_id: insertUser(db, `User ${Math.random()}`),
    datetime: '2026-08-03T20:42:00.000Z',
    total_cents: 1750,
    status: 'COMPLETE',
    ...overrides,
  };
  return db
    .prepare(
      `INSERT INTO sales (sale_number, user_id, datetime, total_cents, status)
       VALUES (@sale_number, @user_id, @datetime, @total_cents, @status)`
    )
    .run(sale).lastInsertRowid;
}

test('sales table has the expected columns', () => {
  const db = migrated();
  assert.deepEqual(columnsOf(db, 'sales'), [
    'id',
    'sale_number',
    'user_id',
    'datetime',
    'total_cents',
    'status',
    'void_reason',
    'voided_by',
    'voided_at',
    'invoice_name',
    'invoice_address',
    'invoice_vat_number',
  ]);
  db.close();
});

test('sale_items table has the expected columns', () => {
  const db = migrated();
  assert.deepEqual(columnsOf(db, 'sale_items'), [
    'id',
    'sale_id',
    'product_id',
    'description',
    'sell_by',
    'qty',
    'unit_price_cents',
    'vat_code',
    'line_total_cents',
    'original_unit_price_cents',
    'price_overridden',
  ]);
  db.close();
});

test('payments table has the expected columns', () => {
  const db = migrated();
  assert.deepEqual(columnsOf(db, 'payments'), [
    'id',
    'sale_id',
    'method',
    'amount_cents',
    'customer_id',
  ]);
  db.close();
});

test('adjustments table has the expected columns', () => {
  const db = migrated();
  assert.deepEqual(columnsOf(db, 'adjustments'), [
    'id',
    'sale_id',
    'type',
    'amount_cents',
    'reason',
    'authorised_by',
  ]);
  db.close();
});

// The matcher on the error message is the point of these three. A bare
// assert.throws would be satisfied by "no such table", so it would pass before
// the migration existed and prove nothing about the constraint.
test('sales rejects a status that is not COMPLETE or VOID', () => {
  const db = migrated();
  assert.throws(() => insertSale(db, { status: 'PENDING' }), /CHECK constraint failed/);
  db.close();
});

test('payments rejects a method the shop does not take', () => {
  const db = migrated();
  const sale = insertSale(db);
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO payments (sale_id, method, amount_cents) VALUES (?, ?, ?)')
        .run(sale, 'BITCOIN', 1750),
    /CHECK constraint failed/
  );
  db.close();
});

test('adjustments rejects a type that is not one of the three', () => {
  const db = migrated();
  const sale = insertSale(db);
  const user = insertUser(db, 'Manager');
  assert.throws(
    () =>
      db
        .prepare(
          'INSERT INTO adjustments (sale_id, type, amount_cents, authorised_by) VALUES (?, ?, ?, ?)'
        )
        .run(sale, 'FREEBIE', -150, user),
    /CHECK constraint failed/
  );
  db.close();
});

test('two sales cannot share a sale_number', () => {
  const db = migrated();
  insertSale(db, { sale_number: '0007' });
  assert.throws(() => insertSale(db, { sale_number: '0007' }), /UNIQUE constraint failed/);
  db.close();
});

// CREDIT is accepted now although Phase 3 builds it: adding it to the CHECK
// later would mean rebuilding the table, and including it costs one word.
test('payments accepts all four methods including CREDIT', () => {
  const db = migrated();
  const sale = insertSale(db);
  const pay = db.prepare('INSERT INTO payments (sale_id, method, amount_cents) VALUES (?, ?, ?)');

  for (const method of ['CASH', 'CARD', 'EFT', 'CREDIT']) {
    pay.run(sale, method, 100);
  }

  const methods = db
    .prepare('SELECT method FROM payments WHERE sale_id = ? ORDER BY id')
    .all(sale)
    .map((row) => row.method);
  assert.deepEqual(methods, ['CASH', 'CARD', 'EFT', 'CREDIT']);
  db.close();
});

test('the payments table has nowhere to put a surcharge', () => {
  // Card surcharging is prohibited in South Africa (PASA rules, the scheme
  // rules, CPA s23). The column is gone, so code that tries to write one
  // fails loudly instead of quietly recording an unlawful charge.
  const db = migrated();
  const sale = insertSale(db);

  assert.throws(
    () =>
      db
        .prepare(
          'INSERT INTO payments (sale_id, method, amount_cents, surcharge_cents) VALUES (?, ?, ?, ?)'
        )
        .run(sale, 'CARD', 10000, 300),
    /no column named surcharge_cents/
  );
  db.close();
});

test('a sale cannot reference a user who does not exist', () => {
  const db = migrated();
  assert.throws(() => insertSale(db, { user_id: 9999 }), /FOREIGN KEY constraint failed/);
  db.close();
});

test('a sale item cannot reference a sale that does not exist', () => {
  const db = migrated();
  const product = insertProduct(db);
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO sale_items
             (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(9999, product, 'Brown bread', 'EACH', 1, 1750, 'ZER', 1750),
    /FOREIGN KEY constraint failed/
  );
  db.close();
});

test('a sale line may have no product behind it', () => {
  // An open-price line rung up at the counter is real money sold, but there
  // is no catalogue row to point at.
  const db = migrated();
  const sale = insertSale(db);

  db.prepare(
    `INSERT INTO sale_items
       (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents)
     VALUES (?, NULL, 'Item', 'EACH', 1, 4500, 'STD', 4500)`
  ).run(sale);

  const row = db.prepare('SELECT product_id, description FROM sale_items WHERE sale_id = ?').get(sale);
  assert.deepEqual(row, { product_id: null, description: 'Item' });
  db.close();
});

test('a sale line still cannot invent a product that does not exist', () => {
  // Nullable is not the same as unchecked: naming a missing product is still
  // a broken reference, not an open-price line.
  const db = migrated();
  const sale = insertSale(db);

  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO sale_items
             (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents)
           VALUES (?, 9999, 'Ghost', 'EACH', 1, 100, 'STD', 100)`
        )
        .run(sale),
    /FOREIGN KEY constraint failed/
  );
  db.close();
});
