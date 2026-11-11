import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale, TAX_INVOICE_ABOVE_CENTS } from '../src/lib/sales.js';
import { isRefusal } from '../src/lib/refusal.js';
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
const countOf = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('the full tax invoice starts above R5,000', () => {
  assert.equal(TAX_INVOICE_ABOVE_CENTS, 500000);
});

test('a sale of exactly R5,000 needs no customer details', () => {
  const { db, userId } = shop();
  const cart = addLine([], { ...BREAD, price_cents: 500000 }, 1);
  assert.ok(completeSale(db, { cart, payments: [cash(500000)], userId }));
  db.close();
});

test('a sale over R5,000 with no customer name is refused and writes nothing', () => {
  const { db, userId } = shop();
  const cart = addLine([], FRIDGE, 1);

  assert.throws(
    () => completeSale(db, { cart, payments: [cash(500001)], userId }),
    (error) => isRefusal(error, 'INVOICE_DETAILS')
  );
  assert.throws(
    () =>
      completeSale(db, {
        cart,
        payments: [cash(500001)],
        userId,
        invoice: { name: 'Sipho Dlamini', address: '   ', vatNumber: '' },
      }),
    (error) => isRefusal(error, 'INVOICE_DETAILS'),
    'an address of spaces is no address'
  );
  assert.equal(countOf(db, 'sales'), 0);
  assert.equal(countOf(db, 'stock_movements'), 0);
  db.close();
});

test('the customer details are kept on the sale itself', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], FRIDGE, 1),
    payments: [cash(500001)],
    userId,
    invoice: { name: ' Sipho Dlamini ', address: '12 Main Road, Umlazi', vatNumber: ' 4123456789 ' },
  });

  assert.deepEqual(
    { ...db.prepare('SELECT invoice_name, invoice_address, invoice_vat_number FROM sales WHERE id = ?').get(saleId) },
    { invoice_name: 'Sipho Dlamini', invoice_address: '12 Main Road, Umlazi', invoice_vat_number: '4123456789' }
  );
  db.close();
});

test('a customer who is not a VAT vendor leaves the VAT number empty', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], FRIDGE, 1),
    payments: [cash(500001)],
    userId,
    invoice: { name: 'Sipho Dlamini', address: '12 Main Road, Umlazi', vatNumber: '' },
  });

  assert.equal(db.prepare('SELECT invoice_vat_number FROM sales WHERE id = ?').get(saleId).invoice_vat_number, null);
  db.close();
});

const SIPHO = { name: 'Sipho Dlamini', address: '12 Main Road, Umlazi', vatNumber: '4123456789' };

function bigSaleReceipt(db, userId) {
  const cart = addLine(addLine([], FRIDGE, 1), BREAD, 2);
  const saleId = completeSale(db, { cart, payments: [cash(503501)], userId, invoice: SIPHO });
  return receiptText(receiptData(db, saleId), { width: 32 });
}

test('a sale over R5,000 prints as a full tax invoice naming the customer', () => {
  const { db, userId } = shop();
  const text = bigSaleReceipt(db, userId);

  assert.ok(text.includes('TAX INVOICE'));
  assert.ok(text.includes('Customer: Sipho Dlamini'));
  assert.ok(text.includes('12 Main Road, Umlazi'));
  assert.ok(text.includes('Customer VAT No: 4123456789'));
  db.close();
});

test('the full tax invoice shows the VAT on every line and in total', () => {
  const { db, userId } = shop();
  const lines = bigSaleReceipt(db, userId).split('\n');

  const after = (description) => lines[lines.indexOf(description) + 2];
  assert.equal(after('Chest freezer'), '  VAT 15%'.padEnd(32 - 'R652.18'.length) + 'R652.18');
  assert.equal(after('Brown bread'), '  Zero-rated'.padEnd(32 - 'R0.00'.length) + 'R0.00');
  assert.ok(lines.includes('VAT included'.padEnd(32 - 'R652.18'.length) + 'R652.18'));
  for (const line of lines) assert.ok(line.length <= 32, `wider than the paper: "${line}"`);
  db.close();
});

test('a sale of R5,000 or less prints no customer block', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, { cart: addLine([], BREAD, 1), payments: [cash(1750)], userId });
  const text = receiptText(receiptData(db, saleId));

  assert.ok(!text.includes('Customer:'));
  db.close();
});

// The spec's three tiers: R50 or less is a till slip showing the VAT, up to
// R5,000 an abridged tax invoice, above that the full one.
const slipFor = (product) => {
  const { db, userId } = shop();
  const saleId = completeSale(db, { cart: addLine([], product, 1), payments: [cash(product.price_cents)], userId });
  const lines = receiptText(receiptData(db, saleId), { width: 32 }).split('\n');
  db.close();
  return lines;
};

test('a slip of R50 or less shows the VAT charged but is not headed Tax Invoice', () => {
  const lines = slipFor({ ...FRIDGE, name: 'Airtime', price_cents: 2300 });
  assert.ok(lines.includes('VAT included'.padEnd(32 - 'R3.00'.length) + 'R3.00'));
  assert.ok(!lines.some((line) => line.includes('TAX INVOICE')));
});

test('a slip over R50 is an abridged tax invoice: headed Tax Invoice, with the VAT', () => {
  const lines = slipFor({ ...FRIDGE, name: 'Paraffin 5L', price_cents: 11500 });
  assert.ok(lines.some((line) => line.trim() === 'TAX INVOICE'));
  assert.ok(lines.includes('VAT included'.padEnd(32 - 'R15.00'.length) + 'R15.00'));
  assert.ok(!lines.some((line) => line.includes('Customer')), 'no customer block below R5,000');
  assert.ok(!lines.some((line) => line.trim().startsWith('VAT 15%')), 'no VAT under each line below R5,000');
});

test('the full tax invoice is headed Tax Invoice once', () => {
  const { db, userId } = shop();
  const lines = bigSaleReceipt(db, userId).split('\n');
  assert.equal(lines.filter((line) => line.trim() === 'TAX INVOICE').length, 1);
  db.close();
});

test('a small sale stores no customer details even if some were typed', () => {
  const { db, userId } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], BREAD, 1),
    payments: [cash(1750)],
    userId,
    invoice: { name: 'Sipho Dlamini', address: '12 Main Road', vatNumber: '' },
  });

  assert.equal(db.prepare('SELECT invoice_name FROM sales WHERE id = ?').get(saleId).invoice_name, null);
  db.close();
});
