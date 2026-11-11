import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// Every money and quantity column. INTEGER affinity alone still stores 17.5 as
// a real number, so the database itself has to refuse it.
const WHOLE_NUMBERS = {
  products: ['price_cents', 'cost_cents', 'units_per_parent'],
  sales: ['total_cents'],
  sale_items: ['qty', 'unit_price_cents', 'line_total_cents', 'original_unit_price_cents'],
  payments: ['amount_cents'],
  adjustments: ['amount_cents'],
  stock_movements: ['qty_change'],
  price_history: ['old_price_cents', 'new_price_cents'],
  customers: ['credit_limit_cents'],
  customer_ledger: ['amount_cents', 'balance_after_cents'],
  shifts: [
    'opening_float_cents',
    'counted_cash_cents',
    'expected_cash_cents',
    'variance_cents',
    'counted_card_cents',
    'expected_card_cents',
    'card_variance_cents',
  ],
  refunds: ['amount_cents'],
  refund_items: ['qty', 'line_total_cents'],
  cash_drops: ['amount_cents'],
};

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  // Only the money rule is under test here; every other column gets a filler.
  db.pragma('foreign_keys = OFF');
  return db;
}

const byTrigger = (error) => error?.code === 'SQLITE_CONSTRAINT_TRIGGER';

test('a fraction of a cent, or text, cannot be written into any money or quantity column', () => {
  const db = shop();

  for (const [table, moneyColumns] of Object.entries(WHOLE_NUMBERS)) {
    const columns = db.pragma(`table_info(${table})`).filter((column) => column.pk === 0);
    for (const target of moneyColumns) {
      for (const bad of [17.5, 'R17.50']) {
        const names = columns.map((column) => column.name);
        const values = columns.map((column) =>
          column.name === target ? bad : column.type === 'INTEGER' ? 1 : 'x'
        );
        assert.throws(
          () => db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(values),
          byTrigger,
          `${table}.${target} = ${JSON.stringify(bad)}`
        );
      }
    }
  }
  db.close();
});

test('an update to a fraction of a cent is refused too, and whole cents still save', () => {
  const db = shop();
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });

  assert.throws(() => db.prepare('UPDATE products SET price_cents = 17.5 WHERE id = ?').run(bread), byTrigger);
  db.prepare('UPDATE products SET price_cents = 1800, cost_cents = 1200 WHERE id = ?').run(bread);
  const saved = db.prepare('SELECT price_cents, cost_cents FROM products WHERE id = ?').get(bread);
  assert.deepEqual({ ...saved }, { price_cents: 1800, cost_cents: 1200 });
  db.close();
});
