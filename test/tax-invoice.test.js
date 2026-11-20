import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { receiptData, receiptText } from '../src/lib/receipt.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const FRIDGE = { id: 1, name: 'Chest freezer', sell_by: 'EACH', vat_code: 'STD', price_cents: 500001 };
const BREAD = { id: 2, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const insert = db.prepare('INSERT INTO products (id, name, sell_by, vat_code, price_cents) VALUES (?, ?, ?, ?, ?)');
  for (const product of [FRIDGE, BREAD]) {
    insert.run(product.id, product.name, product.sell_by, product.vat_code, product.price_cents);
  }
  return { db, userId };
}

const cash = (amount) => ({ method: 'CASH', amount_cents: amount });

const storedBuyer = (db, saleId) =>
  db.prepare('SELECT invoice_name, invoice_address, invoice_vat_number FROM sales WHERE id = ?').get(saleId);

test('a sale over R5,000 completes without customer details', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, { cart: addLine([], FRIDGE, 1), payments: [cash(500001)], userId });

  assert.deepEqual(
    { ...storedBuyer(db, saleId) },
    { invoice_name: null, invoice_address: null, invoice_vat_number: null }
  );
  db.close();
});

test('customer details passed in are not stored on the sale', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], FRIDGE, 1),
    payments: [cash(500001)],
    userId,
    invoice: { name: 'Sipho Dlamini', address: '12 Main Road, Umlazi', vatNumber: '4123456789' },
  });

  assert.deepEqual(
    { ...storedBuyer(db, saleId) },
    { invoice_name: null, invoice_address: null, invoice_vat_number: null }
  );
  db.close();
});

test('no receipt mentions VAT or a tax invoice, whatever the sale total', () => {
  const { db, userId } = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('vat_number', '4123456789');

  for (const product of [BREAD, { ...FRIDGE, price_cents: 500000 }, FRIDGE]) {
    const saleId = completeSale(db, {
      cart: addLine([], product, 1),
      payments: [cash(product.price_cents)],
      userId,
    });
    const text = receiptText(receiptData(db, saleId), { width: 32 });
    assert.doesNotMatch(text, /VAT|TAX INVOICE/i, `${product.price_cents} cents:\n${text}`);
  }
  db.close();
});
