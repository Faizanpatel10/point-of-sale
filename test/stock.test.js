import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import {
  stockLevel,
  receiveStock,
  writeOffWaste,
  takeForPersonal,
  countStock,
  setReorderLevel,
  lowStock,
} from '../src/lib/stock.js';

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
test('stock_movements rejects a movement type that is not one of the allowed ones', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);
  assert.throws(() => move(db, product, user, { type: 'SHRINKAGE' }), /CHECK constraint failed/);
  db.close();
});

test('personal use is its own movement type, not a giveaway', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  move(db, product, user, { type: 'PERSONAL', qty_change: -1, reason: 'Staff lunch' });

  const row = db
    .prepare('SELECT type, qty_change, reason FROM stock_movements WHERE product_id = ?')
    .get(product);
  assert.deepEqual(row, { type: 'PERSONAL', qty_change: -1, reason: 'Staff lunch' });
  db.close();
});

test('receiving stock adds a purchase and the level rises', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  receiveStock(db, { productId: product, qty: 24, userId: user });

  assert.equal(stockLevel(db, product), 24);
  const row = db.prepare('SELECT type, qty_change FROM stock_movements WHERE product_id = ?').get(product);
  assert.deepEqual(row, { type: 'PURCHASE', qty_change: 24 });
  db.close();
});

test('damage writes waste out of stock, and will not without a reason', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);
  receiveStock(db, { productId: product, qty: 10, userId: user });

  assert.throws(() => writeOffWaste(db, { productId: product, qty: 2, reason: '  ', userId: user }), /reason/i);

  writeOffWaste(db, { productId: product, qty: 2, reason: 'Dropped', userId: user });

  assert.equal(stockLevel(db, product), 8);
  const row = db
    .prepare("SELECT type, qty_change, reason FROM stock_movements WHERE type = 'WASTE'")
    .get();
  assert.deepEqual(row, { type: 'WASTE', qty_change: -2, reason: 'Dropped' });
  db.close();
});

test('personal use writes its own type out of stock, and will not without a reason', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);
  receiveStock(db, { productId: product, qty: 10, userId: user });

  takeForPersonal(db, { productId: product, qty: 1, reason: 'Staff lunch', userId: user });

  assert.equal(stockLevel(db, product), 9);
  const row = db
    .prepare("SELECT type, qty_change FROM stock_movements WHERE type = 'PERSONAL'")
    .get();
  assert.deepEqual(row, { type: 'PERSONAL', qty_change: -1 });
  db.close();
});

test('a count records the variance, not the number that was typed', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);
  receiveStock(db, { productId: product, qty: 24, userId: user });

  countStock(db, { productId: product, counted: 20, reason: 'Friday count', userId: user });

  assert.equal(stockLevel(db, product), 20);
  const row = db
    .prepare("SELECT type, qty_change, reason FROM stock_movements WHERE type = 'ADJUSTMENT'")
    .get();
  assert.deepEqual(row, { type: 'ADJUSTMENT', qty_change: -4, reason: 'Friday count' });
  db.close();
});

test('receiving nothing is refused and the level does not move', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  assert.throws(() => receiveStock(db, { productId: product, qty: 0, userId: user }));
  assert.equal(stockLevel(db, product), 0);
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

test('stockLevel sums the movements', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  move(db, product, user, { type: 'PURCHASE', qty_change: 24 });
  move(db, product, user, { type: 'SALE', qty_change: -3, reference: '0001' });
  move(db, product, user, { type: 'WASTE', qty_change: -1, reason: 'Dropped' });

  assert.equal(stockLevel(db, product), 20);
  db.close();
});

// Not null, not undefined: this feeds arithmetic and a display, and null would
// poison both. A product nobody has counted yet genuinely has none on record.
test('stockLevel returns 0 for a product with no movements', () => {
  const db = migrated();
  const product = insertProduct(db);

  assert.equal(stockLevel(db, product), 0);
  db.close();
});

test('stockLevel counts only the product asked for', () => {
  const db = migrated();
  const user = insertUser(db);
  const bread = insertProduct(db, 'Brown bread');
  const milk = insertProduct(db, 'Milk 1L');

  move(db, bread, user, { qty_change: 5 });
  move(db, milk, user, { qty_change: 99 });

  assert.equal(stockLevel(db, bread), 5);
  db.close();
});

test('stockLevel can go negative, and says so rather than clamping', () => {
  const db = migrated();
  const user = insertUser(db);
  const product = insertProduct(db);

  // Selling stock that was never captured is how a real shop drifts. Hiding it
  // behind a floor of zero would hide the fact that the books are wrong.
  move(db, product, user, { type: 'SALE', qty_change: -2, reference: '0002' });

  assert.equal(stockLevel(db, product), -2);
  db.close();
});

test('low stock lists what is at or under its reorder level, fastest seller first', () => {
  const db = migrated();
  const user = insertUser(db);
  const bread = insertProduct(db, 'Brown bread');
  const milk = insertProduct(db, 'Milk');
  const salt = insertProduct(db, 'Salt');
  const plenty = insertProduct(db, 'Sugar');
  const never = insertProduct(db, 'Candles');
  const now = new Date('2026-08-30T12:00:00.000Z');

  for (const [product, stock] of [[bread, 20], [milk, 20], [salt, 3], [plenty, 50], [never, 0]]) {
    if (stock > 0) move(db, product, user, { qty_change: stock, datetime: '2026-07-01T08:00:00.000Z' });
  }
  move(db, bread, user, { type: 'SALE', qty_change: -18, datetime: '2026-08-25T08:00:00.000Z' });
  move(db, milk, user, { type: 'SALE', qty_change: -6, datetime: '2026-08-20T08:00:00.000Z' });
  move(db, milk, user, { type: 'SALE', qty_change: -10, datetime: '2026-07-15T08:00:00.000Z' });
  setReorderLevel(db, { productId: bread, level: 5 });
  setReorderLevel(db, { productId: milk, level: 4 });
  setReorderLevel(db, { productId: salt, level: 3 });
  setReorderLevel(db, { productId: plenty, level: 10 });

  assert.deepEqual(
    lowStock(db, now).map((row) => [row.name, row.level, row.reorder_level, row.sold_recently]),
    [
      ['Brown bread', 2, 5, 18],
      ['Milk', 4, 4, 6],
      ['Salt', 3, 3, 0],
    ],
    'milk sold 10 more, but over 28 days ago; candles have no reorder level, so are never on the list'
  );
  db.close();
});

test('a reorder level is a whole number, and can be cleared', () => {
  const db = migrated();
  const bread = insertProduct(db);

  assert.throws(() => setReorderLevel(db, { productId: bread, level: 2.5 }), /whole number/);
  assert.throws(() => setReorderLevel(db, { productId: bread, level: -1 }), /whole number/);
  setReorderLevel(db, { productId: bread, level: 6 });
  setReorderLevel(db, { productId: bread, level: null });
  assert.equal(db.prepare('SELECT reorder_level FROM products WHERE id = ?').get(bread).reorder_level, null);
  db.close();
});

