import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { findOrCreateCustomer, deactivateCustomer, recordPayment } from '../src/lib/credit.js';
import { receiptData, receiptText, receiptEscPos } from '../src/lib/receipt.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const BREAD = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
const TOMATOES = { name: 'Tomatoes', sell_by: 'WEIGHT', vat_code: 'ZER', price_cents: 3875 };

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = { ...BREAD, id: createProduct(db, BREAD) };
  const tomatoes = { ...TOMATOES, id: createProduct(db, TOMATOES) };
  return { db, userId, bread, tomatoes };
}

const cash = (amount) => ({ method: 'CASH', amount_cents: amount });

function breadSale(db, userId, bread) {
  return completeSale(db, {
    cart: addLine([], bread, 2),
    payments: [cash(3500)],
    adjustments: [],
    userId,
  });
}

test('receiptData assembles the whole sale, including who sold it', () => {
  const { db, userId, bread } = shop();
  const saleId = breadSale(db, userId, bread);

  const data = receiptData(db, saleId);

  assert.equal(data.saleNumber, '0001');
  assert.equal(data.cashier, 'Suraya');
  assert.equal(data.totalCents, 3500);
  assert.equal(data.lines.length, 1);
  assert.deepEqual(data.payments, [{ method: 'CASH', amount_cents: 3500, customer_name: null }]);
});

test('receiptData is null for a sale that never happened', () => {
  const { db } = shop();
  assert.equal(receiptData(db, 999), null);
});

test('the receipt carries shop name, date, number, cashier, lines and total', () => {
  const { db, userId, bread } = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('shop_name', 'Mad Mo Spaza');
  const text = receiptText(receiptData(db, breadSale(db, userId, bread)));

  assert.match(text, /Mad Mo Spaza/);
  assert.match(text, /Sale 0001/);
  assert.match(text, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/, 'dated to the minute');
  assert.match(text, /Cashier: Suraya/);
  assert.match(text, /Brown bread/);
  assert.match(text, /2 @ R17\.50/);
  assert.match(text, /TOTAL.*R35\.00/);
  assert.match(text, /Cash.*R35\.00/);
});

test('a missing shop name prints loudly, never silently wrong', () => {
  const { db, userId, bread } = shop();
  const text = receiptText(receiptData(db, breadSale(db, userId, bread)));

  assert.match(text, /SET SHOP NAME IN SETTINGS/);
});

test('every receipt line fits the paper width, money against the right edge', () => {
  const { db, userId, bread } = shop();
  const text = receiptText(receiptData(db, breadSale(db, userId, bread)), { width: 32 });

  for (const line of text.split('\n')) {
    assert.ok(line.length <= 32, `wider than the paper: "${line}"`);
  }
  const totalLine = text.split('\n').find((line) => line.startsWith('TOTAL'));
  assert.equal(totalLine.length, 32, 'the total ends flush at the right edge');
  assert.match(totalLine, /R35\.00$/);
});

test('a weighed line shows grams and the per-kilogram price', () => {
  const { db, userId, tomatoes } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], tomatoes, 1350),
    payments: [cash(5231)],
    adjustments: [],
    userId,
  });

  const text = receiptText(receiptData(db, saleId));

  assert.match(text, /1350 g @ R38\.75\/kg/);
  assert.match(text, /R52\.31/);
});

test('adjustments print signed, so the arithmetic on paper adds up', () => {
  const { db, userId, bread } = shop();
  const saleId = completeSale(db, {
    cart: addLine([], bread, 2), // 3500
    payments: [cash(3300)],
    adjustments: [
      { type: 'DISCOUNT', amount_cents: 150, reason: 'Bulk', authorised_by: userId },
      { type: 'ROUNDING', amount_cents: 50, reason: null, authorised_by: userId },
    ],
    userId,
  });

  const text = receiptText(receiptData(db, saleId));

  assert.match(text, /Discount.*-R1\.50/);
  assert.match(text, /Rounding.*-R0\.50/);
});

test('cash rounding collected extra prints as a plus', () => {
  const { db, userId } = shop();
  const odd = { name: 'Odd loaf', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1748 };
  odd.id = createProduct(db, odd);
  const saleId = completeSale(db, {
    cart: addLine([], odd, 1),
    payments: [cash(1750)],
    adjustments: [{ type: 'ROUNDING', amount_cents: -2, reason: 'Cash rounded', authorised_by: userId }],
    userId,
  });

  const text = receiptText(receiptData(db, saleId));

  assert.match(text, /Rounding.*\+R0\.02/);
});

test('change prints when it is known and not on a reprint', () => {
  const { db, userId, bread } = shop();
  const data = receiptData(db, breadSale(db, userId, bread));

  assert.match(receiptText(data, { changeCents: 1500 }), /Change.*R15\.00/);
  assert.doesNotMatch(receiptText(data), /Change/, 'a reprint does not invent a change figure');
});

test('a voided sale can never pass as a live receipt', () => {
  const { db, userId, bread } = shop();
  const saleId = breadSale(db, userId, bread);
  db.prepare("UPDATE sales SET status = 'VOID' WHERE id = ?").run(saleId);

  assert.match(receiptText(receiptData(db, saleId)), /\*\*\* VOID \*\*\*/);
});

test('the printer bytes are ESC/POS: initialise, text, feed, cut', () => {
  const bytes = receiptEscPos('Sale 0001');

  assert.deepEqual([...bytes.subarray(0, 2)], [0x1b, 0x40], 'starts by initialising the printer');
  assert.deepEqual([...bytes.subarray(-4)], [0x1d, 0x56, 0x42, 0x03], 'ends with a fed partial cut');
  assert.ok(bytes.includes(Buffer.from('Sale 0001')), 'the receipt text is in the middle');
});

test('the payment receipt carries the address but not the VAT number', () => {
  const { db, userId, bread } = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('shop_name', 'Mad Mo Spaza');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('shop_address', '12 Main Rd, Azaadville');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('vat_number', '4123456789');

  const text = receiptText(receiptData(db, breadSale(db, userId, bread)));

  assert.match(text, /12 Main Rd, Azaadville/);
  assert.doesNotMatch(text, /VAT/);
});

test('the paper width comes from settings, not a number in the code', () => {
  const { db, userId, bread } = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('receipt_paper_mm', '80');
  const data = receiptData(db, breadSale(db, userId, bread));

  assert.equal(data.widthColumns, 48, '80mm paper takes 48 columns');
  const totalLine = receiptText(data).split('\n').find((line) => line.startsWith('TOTAL'));
  assert.equal(totalLine.length, 48, 'and the total stretches to the wider edge');
});

test('a long address wraps instead of running off the paper', () => {
  const { db, userId, bread } = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
    'shop_address',
    '12 Main Road, Azaadville Extension 3, Krugersdorp, Gauteng'
  );

  const text = receiptText(receiptData(db, breadSale(db, userId, bread)));

  for (const line of text.split('\n')) {
    assert.ok(line.length <= 32, `wider than the paper: "${line}"`);
  }
  assert.match(text, /Azaadville/, 'and it is all still there');
  assert.match(text, /Gauteng/);
});

test('a credit sale names the customer, and deleting them keeps the name off the phone', () => {
  const { db, userId, bread } = shop();
  findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567', address: '12 Main Road' });
  const saleId = completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CREDIT', amount_cents: 1750, customer_name: 'Thandi' }],
    adjustments: [],
    userId,
  });

  const before = receiptText(receiptData(db, saleId));
  assert.match(before, /Credit Thandi/);
  assert.doesNotMatch(before, /0821234567/);
  assert.doesNotMatch(before, /12 Main Road/);

  const customerId = db.prepare("SELECT id FROM customers WHERE name = 'Thandi'").get().id;
  recordPayment(db, { customerId, amountCents: 1750, userId });
  deactivateCustomer(db, customerId);

  const after = receiptText(receiptData(db, saleId));
  assert.match(after, /Credit Thandi/);
  assert.doesNotMatch(after, /0821234567/);
  assert.doesNotMatch(after, /12 Main Road/);
});
