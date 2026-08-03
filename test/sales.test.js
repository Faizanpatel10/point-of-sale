import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { addLine, cartTotal } from '../src/lib/cart.js';
import { stockLevel } from '../src/lib/stock.js';
import { completeSale } from '../src/lib/sales.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const BREAD = { id: 1, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
const TOMATOES = { id: 2, name: 'Tomatoes', sell_by: 'WEIGHT', vat_code: 'ZER', price_cents: 3875 };

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const insert = db.prepare(
    'INSERT INTO products (id, name, sell_by, vat_code, price_cents) VALUES (?, ?, ?, ?, ?)'
  );
  for (const product of [BREAD, TOMATOES]) {
    insert.run(product.id, product.name, product.sell_by, product.vat_code, product.price_cents);
  }
  return { db, userId };
}

const cash = (amount) => ({ method: 'CASH', amount_cents: amount, surcharge_cents: 0 });
const countOf = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('completeSale writes the sale, its lines and its payment', () => {
  const { db, userId } = shop();
  const cart = addLine([], BREAD, 2);

  const saleId = completeSale(db, {
    cart,
    payments: [cash(3500)],
    adjustments: [],
    userId,
  });

  const sale = db.prepare('SELECT user_id, total_cents, status FROM sales WHERE id = ?').get(saleId);
  assert.deepEqual(sale, { user_id: userId, total_cents: 3500, status: 'COMPLETE' });

  const items = db.prepare('SELECT description, qty, line_total_cents FROM sale_items WHERE sale_id = ?').all(saleId);
  assert.deepEqual(items, [{ description: 'Brown bread', qty: 2, line_total_cents: 3500 }]);

  const payments = db.prepare('SELECT method, amount_cents FROM payments WHERE sale_id = ?').all(saleId);
  assert.deepEqual(payments, [{ method: 'CASH', amount_cents: 3500 }]);
  db.close();
});

test('completeSale records the total the cart computed', () => {
  const { db, userId } = shop();
  const cart = addLine(addLine([], BREAD, 1), TOMATOES, 1350);

  const saleId = completeSale(db, {
    cart,
    payments: [cash(cartTotal(cart))],
    adjustments: [],
    userId,
  });

  assert.equal(db.prepare('SELECT total_cents FROM sales WHERE id = ?').get(saleId).total_cents, 6981);
  db.close();
});

test('an unbalanced sale throws and writes nothing at all', () => {
  const { db, userId } = shop();
  const cart = addLine([], BREAD, 2);

  assert.throws(
    () =>
      completeSale(db, {
        cart,
        payments: [cash(3400)], // a cent short of 3500, by a hundred
        adjustments: [],
        userId,
      }),
    /balance/i
  );

  // Proved directly against the tables, not through an HTTP status.
  assert.equal(countOf(db, 'sales'), 0, 'no sale');
  assert.equal(countOf(db, 'sale_items'), 0, 'no lines');
  assert.equal(countOf(db, 'payments'), 0, 'no payments');
  assert.equal(countOf(db, 'stock_movements'), 0, 'and no stock moved');
  db.close();
});

test('a failure partway through leaves nothing behind', () => {
  const { db, userId } = shop();
  // A line naming a product that does not exist fails the foreign key on
  // sale_items, after the sale row has already been inserted.
  const cart = addLine([], { ...BREAD, id: 999 }, 1);

  // Matched on the message so this cannot pass by failing early at the balance
  // check: it has to get as far as writing a line before it breaks.
  assert.throws(
    () => completeSale(db, { cart, payments: [cash(1750)], adjustments: [], userId }),
    /FOREIGN KEY constraint failed/
  );

  assert.equal(countOf(db, 'sales'), 0, 'the sale row was rolled back too');
  assert.equal(countOf(db, 'sale_items'), 0);
  db.close();
});

test('a completed sale writes one stock movement per line, going out', () => {
  const { db, userId } = shop();
  const cart = addLine(addLine([], BREAD, 2), TOMATOES, 1350);

  const saleId = completeSale(db, {
    cart,
    payments: [cash(cartTotal(cart))],
    adjustments: [],
    userId,
  });

  const movements = db
    .prepare('SELECT product_id, type, qty_change, reference FROM stock_movements ORDER BY id')
    .all();
  const saleNumber = db.prepare('SELECT sale_number FROM sales WHERE id = ?').get(saleId).sale_number;

  assert.deepEqual(movements, [
    { product_id: 1, type: 'SALE', qty_change: -2, reference: saleNumber },
    { product_id: 2, type: 'SALE', qty_change: -1350, reference: saleNumber },
  ]);
  assert.equal(stockLevel(db, BREAD.id), -2, 'and the level follows');
  db.close();
});

test('adjustments are written with their type, reason and who allowed them', () => {
  const { db, userId } = shop();
  const cart = addLine([], BREAD, 2);

  const saleId = completeSale(db, {
    cart,
    payments: [cash(3400)],
    adjustments: [{ type: 'ROUNDING', amount_cents: 100, reason: 'Rounded down', authorised_by: userId }],
    userId,
  });

  const adjustments = db
    .prepare('SELECT type, amount_cents, reason, authorised_by FROM adjustments WHERE sale_id = ?')
    .all(saleId);
  assert.deepEqual(adjustments, [
    { type: 'ROUNDING', amount_cents: 100, reason: 'Rounded down', authorised_by: userId },
  ]);
  db.close();
});
