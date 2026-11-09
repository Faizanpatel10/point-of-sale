import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import {
  findOrCreateCustomer,
  customerBalance,
  recordCharge,
  recordPayment,
  listCustomers,
  customerLedger,
  wouldExceedLimit,
  deactivateCustomer,
  setCustomerDetails,
} from '../src/lib/credit.js';
import { completeSale } from '../src/lib/sales.js';
import { isRefusal } from '../src/lib/refusal.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return { db, userId };
}

test('the credit tables hold what a page in the book holds', () => {
  const { db } = shop();

  assert.deepEqual(
    db.pragma('table_info(customers)').map((column) => column.name),
    ['id', 'name', 'phone', 'created_at', 'active', 'address', 'credit_limit_cents']
  );
  assert.deepEqual(
    db.pragma('table_info(customer_ledger)').map((column) => column.name),
    ['id', 'customer_id', 'type', 'amount_cents', 'balance_after_cents', 'sale_id', 'datetime', 'user_id']
  );
  assert.ok(
    db.pragma('table_info(payments)').some((column) => column.name === 'customer_id'),
    'a credit payment says whose account it went to'
  );
  db.close();
});

test('a customer is found by name rather than added twice', () => {
  const { db } = shop();

  const first = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  const again = findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(first, again);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
});

test('the same name in different letters is the same person', () => {
  const { db } = shop();

  // A book does not have a "thandi" page and a "Thandi" page.
  const first = findOrCreateCustomer(db, { name: 'Thandi' });
  const shouted = findOrCreateCustomer(db, { name: 'THANDI' });

  assert.equal(first, shouted);
});

test('a name is trimmed, and an empty one is refused', () => {
  const { db } = shop();

  const id = findOrCreateCustomer(db, { name: '  Thandi  ' });
  assert.equal(db.prepare('SELECT name FROM customers WHERE id = ?').get(id).name, 'Thandi');

  // Credit written against nobody is money the shop can never collect.
  assert.throws(() => findOrCreateCustomer(db, { name: '   ' }), /name/i);
});

test('a phone number is kept when first given and not wiped later', () => {
  const { db } = shop();

  const id = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });
  findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(db.prepare('SELECT phone FROM customers WHERE id = ?').get(id).phone, '0821234567');
});

test('a phone number given later fills in a blank one', () => {
  const { db } = shop();

  const id = findOrCreateCustomer(db, { name: 'Thandi' });
  findOrCreateCustomer(db, { name: 'Thandi', phone: '0821234567' });

  assert.equal(db.prepare('SELECT phone FROM customers WHERE id = ?').get(id).phone, '0821234567');
});

test('a new customer owes nothing', () => {
  const { db } = shop();

  assert.equal(customerBalance(db, findOrCreateCustomer(db, { name: 'Thandi' })), 0);
});

test('a charge adds to what is owed and a payment takes it away', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  recordCharge(db, { customerId: customer, amountCents: 5000, saleId: null, userId });
  assert.equal(customerBalance(db, customer), 5000);

  recordPayment(db, { customerId: customer, amountCents: 2000, userId });
  assert.equal(customerBalance(db, customer), 3000);
});

test('the balance is the sum of the page, and the running total agrees with it', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  recordCharge(db, { customerId: customer, amountCents: 5000, saleId: null, userId });
  recordPayment(db, { customerId: customer, amountCents: 2000, userId });
  recordCharge(db, { customerId: customer, amountCents: 1500, saleId: null, userId });

  const last = db
    .prepare('SELECT balance_after_cents FROM customer_ledger ORDER BY id DESC LIMIT 1')
    .get().balance_after_cents;
  // Two ways of knowing the same thing. If they ever disagree, the book is
  // wrong and nobody can tell which half to believe.
  assert.equal(customerBalance(db, customer), 4500);
  assert.equal(last, 4500);
});

test('a payment is stored as a negative amount so the column sums', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  recordCharge(db, { customerId: customer, amountCents: 5000, saleId: null, userId });
  recordPayment(db, { customerId: customer, amountCents: 2000, userId });

  const rows = db.prepare('SELECT type, amount_cents FROM customer_ledger ORDER BY id').all();
  assert.deepEqual(rows, [
    { type: 'CHARGE', amount_cents: 5000 },
    { type: 'PAYMENT', amount_cents: -2000 },
  ]);
});

test('paying more than is owed leaves the shop owing the customer', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  recordCharge(db, { customerId: customer, amountCents: 5000, saleId: null, userId });
  recordPayment(db, { customerId: customer, amountCents: 6000, userId });

  // Recorded honestly rather than clamped at zero: an overpayment is a real
  // thing that happens, and hiding it would lose the customer's money.
  assert.equal(customerBalance(db, customer), -1000);
});

test('a charge or payment of nothing is refused', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  assert.throws(() => recordCharge(db, { customerId: customer, amountCents: 0, saleId: null, userId }));
  assert.throws(() => recordPayment(db, { customerId: customer, amountCents: -500, userId }));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n, 0);
});

test('listCustomers shows who owes what, most owed first', () => {
  const { db, userId } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  const sipho = findOrCreateCustomer(db, { name: 'Sipho' });
  findOrCreateCustomer(db, { name: 'Nobody' });

  recordCharge(db, { customerId: thandi, amountCents: 5000, saleId: null, userId });
  recordCharge(db, { customerId: sipho, amountCents: 9000, saleId: null, userId });

  const customers = listCustomers(db);
  assert.deepEqual(
    customers.map((customer) => [customer.name, customer.balance_cents]),
    [
      ['Sipho', 9000],
      ['Thandi', 5000],
      ['Nobody', 0],
    ]
  );
  assert.match(customers.find((customer) => customer.name === 'Sipho').last_datetime, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(customers.find((customer) => customer.name === 'Nobody').last_datetime, null);
});

test('a customer page reads newest first', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  recordCharge(db, { customerId: customer, amountCents: 5000, saleId: null, userId });
  recordPayment(db, { customerId: customer, amountCents: 2000, userId });

  const page = customerLedger(db, customer);
  assert.deepEqual(
    page.map((row) => [row.type, row.amount_cents, row.balance_after_cents]),
    [
      ['PAYMENT', -2000, 3000],
      ['CHARGE', 5000, 5000],
    ]
  );
  assert.equal(page[0].recorded_by, 'Suraya', 'and says who wrote it');
});

test('an address is kept when first given and not wiped later', () => {
  const { db } = shop();

  const id = findOrCreateCustomer(db, { name: 'Thandi', address: '12 Main Road' });
  findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(db.prepare('SELECT address FROM customers WHERE id = ?').get(id).address, '12 Main Road');
});

test('a later address fills a blank, the way a later phone does', () => {
  const { db } = shop();

  const id = findOrCreateCustomer(db, { name: 'Thandi' });
  findOrCreateCustomer(db, { name: 'Thandi', address: '12 Main Road' });

  assert.equal(db.prepare('SELECT address FROM customers WHERE id = ?').get(id).address, '12 Main Road');
});

test('a credit limit is stored in cents, and a blank means no cap', () => {
  const { db } = shop();

  const capped = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 100000 });
  const open = findOrCreateCustomer(db, { name: 'Sipho' });

  assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(capped).credit_limit_cents, 100000);
  assert.equal(db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(open).credit_limit_cents, null);
});

test('a charge that would pass the limit is refused; one that lands on it is not', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 5000 });

  assert.equal(wouldExceedLimit(db, customer, 5000), false, 'exactly the limit is allowed');
  assert.equal(wouldExceedLimit(db, customer, 5001), true);

  recordCharge(db, { customerId: customer, amountCents: 4000, userId });
  assert.equal(wouldExceedLimit(db, customer, 1000), false);
  assert.equal(wouldExceedLimit(db, customer, 1001), true);
});

test('completing a sale refuses credit past the limit unless a manager allowed it', () => {
  const { db, userId } = shop();
  const thandi = findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: 2000 });
  const line = { product_id: null, description: 'Item', sell_by: 'EACH', qty: 1, unit_price_cents: 3000, vat_code: 'ZER', line_total_cents: 3000 };
  const sale = (overLimitBy) => completeSale(db, {
    cart: [line],
    payments: [
      { method: 'CREDIT', amount_cents: 1500, customer_name: 'Thandi', over_limit_by: overLimitBy },
      { method: 'CREDIT', amount_cents: 1500, customer_name: 'Thandi', over_limit_by: overLimitBy },
    ],
    userId,
  });

  assert.throws(() => sale(null), (error) => isRefusal(error, 'OVER_LIMIT'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0, 'nothing half-written');
  assert.equal(customerBalance(db, thandi), 0);

  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  sale(manager);
  assert.equal(customerBalance(db, thandi), 3000);
});

test('no limit means the till does not cap the account', () => {
  const { db } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(wouldExceedLimit(db, customer, 999999), false);
});

test('a customer who owes nothing can be taken off the book', () => {
  const { db } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });

  deactivateCustomer(db, customer);

  assert.equal(listCustomers(db).length, 0);
  assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(customer).active, 0);
});

test('a customer who still owes cannot be taken off the book', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi' });
  recordCharge(db, { customerId: customer, amountCents: 500, userId });

  assert.throws(() => deactivateCustomer(db, customer), /owe/i);
  assert.equal(listCustomers(db)[0].name, 'Thandi');
});

test('charging a removed customer puts them back on the book', () => {
  const { db } = shop();
  const first = findOrCreateCustomer(db, { name: 'Thandi' });
  deactivateCustomer(db, first);

  const again = findOrCreateCustomer(db, { name: 'Thandi' });

  assert.equal(again, first);
  assert.equal(db.prepare('SELECT active FROM customers WHERE id = ?').get(first).active, 1);
  assert.equal(listCustomers(db)[0].name, 'Thandi');
});

test('a customer name, phone and address can be rewritten', () => {
  const { db, userId } = shop();
  const customer = findOrCreateCustomer(db, { name: 'Thandi', phone: '0821111111' });

  setCustomerDetails(db, customer, {
    name: 'Thandi Nkosi',
    phone: '0822222222',
    address: '12 Main Road',
    creditLimitCents: null,
    userId,
  });

  assert.deepEqual(db.prepare('SELECT name, phone, address FROM customers WHERE id = ?').get(customer), {
    name: 'Thandi Nkosi',
    phone: '0822222222',
    address: '12 Main Road',
  });
});
