import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale, voidSale } from '../src/lib/sales.js';
import { stockLevel } from '../src/lib/stock.js';
import { customerBalance, customerLedger, findOrCreateCustomer } from '../src/lib/credit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, cashier, manager, bread };
}

const sell = ({ db, cashier, bread }, quantity = 2) =>
  completeSale(db, {
    cart: addLine([], bread, quantity),
    payments: [{ method: 'CASH', amount_cents: 1750 * quantity }],
    adjustments: [],
    cashier,
    userId: cashier,
  });

// The same two loaves, written to a name in the book instead of paid for.
const sellOnAccount = ({ db, cashier, bread }, name = 'Thandi') => {
  findOrCreateCustomer(db, { name });
  return completeSale(db, {
    cart: addLine([], bread, 2),
    payments: [{ method: 'CREDIT', amount_cents: 3500, customer_name: name }],
    adjustments: [],
    userId: cashier,
  });
};

const onlyCustomer = (db) => db.prepare('SELECT id FROM customers').get().id;

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields = {}, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const GOOD = { reason: 'Rang up the wrong customer', manager_name: 'Mo', manager_pin: '9999' };

test('a manager voids a sale, and the record says who, why and when', async () => {
  const fixture = shop();
  const saleId = sell(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(response.status, 302);
    const sale = fixture.db
      .prepare('SELECT status, void_reason, voided_by, voided_at FROM sales WHERE id = ?')
      .get(saleId);
    assert.equal(sale.status, 'VOID');
    assert.equal(sale.void_reason, 'Rang up the wrong customer');
    assert.equal(sale.voided_by, fixture.manager, 'the manager who allowed it, not the cashier');
    assert.match(sale.voided_at, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('voiding puts the stock back', async () => {
  const fixture = shop();
  const saleId = sell(fixture, 2);
  const { server, base } = await startApp(fixture.db);

  try {
    assert.equal(stockLevel(fixture.db, fixture.bread.id), -2, 'two loaves went out');

    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0, 'and came back');
    const movements = fixture.db
      .prepare('SELECT type, qty_change, reason FROM stock_movements ORDER BY id')
      .all();
    assert.equal(movements.length, 2, 'the original movement stays; a reversal is added');
    assert.equal(movements[1].type, 'ADJUSTMENT');
    assert.equal(movements[1].qty_change, 2);
    assert.match(movements[1].reason, /[Vv]oid/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a void needs a reason', async () => {
  const fixture = shop();
  const saleId = sell(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/sales/${saleId}/void`, { ...GOOD, reason: '   ' }, cookie);

    assert.equal(response.status, 400);
    assert.equal(fixture.db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a cashier alone cannot void, and neither can a wrong PIN', async () => {
  const fixture = shop();
  const saleId = sell(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');

    const alone = await post(base, `/sales/${saleId}/void`, { reason: 'Oops' }, cookie);
    assert.equal(alone.status, 401);

    const wrong = await post(base, `/sales/${saleId}/void`, { ...GOOD, manager_pin: '0000' }, cookie);
    assert.equal(wrong.status, 401);

    // A cashier's own name and PIN in the manager boxes must not work either.
    const selfSigned = await post(
      base,
      `/sales/${saleId}/void`,
      { reason: 'Oops', manager_name: 'Suraya', manager_pin: '1111' },
      cookie
    );
    assert.equal(selfSigned.status, 401);

    assert.equal(fixture.db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
    assert.equal(stockLevel(fixture.db, fixture.bread.id), -2, 'and no stock moved');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a sale can only be voided once', async () => {
  const fixture = shop();
  const saleId = sell(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    // From a second sign-in, so it is the database refusing and not the
    // server's repeated-request guard answering the same screen twice.
    const again = await post(base, `/sales/${saleId}/void`, GOOD, await signIn(base, 'Suraya', '1111'));

    assert.equal(again.status, 400);
    // Twice would return the stock twice and invent goods out of nothing.
    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0);
    assert.equal(
      fixture.db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n,
      2,
      'no second reversal'
    );
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a sale with an open-price line can still be voided', async () => {
  const fixture = shop();
  // Most of this shop's sales carry a typed price with no catalogue row
  // behind it. A void has to put back the bread and quietly skip the open
  // line, which has no stock to return.
  const openPriceItem = { id: null, name: 'Item', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2500 };
  const cart = addLine(addLine([], fixture.bread, 1), openPriceItem, 1);
  const saleId = completeSale(fixture.db, {
    cart,
    payments: [{ method: 'CASH', amount_cents: 1750 + 2500 }],
    adjustments: [],
    userId: fixture.cashier,
  });
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(response.status, 302);
    assert.equal(fixture.db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'VOID');
    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0, 'the bread came back');
    // One movement out for the bread, one back. The open line moves nothing
    // in either direction.
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n, 2);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('voiding a sale that does not exist is a 404', async () => {
  const fixture = shop();
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    assert.equal((await post(base, '/sales/999/void', GOOD, cookie)).status, 404);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('the voided sale then prints as VOID and shows why', async () => {
  const fixture = shop();
  const saleId = sell(fixture);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    const receipt = await (await fetch(`${base}/sales/${saleId}/receipt`, { headers: { cookie } })).text();
    assert.match(receipt, /\*\*\* VOID \*\*\*/);
    assert.match(receipt, /Rang up the wrong customer/);

    const list = await (await fetch(`${base}/sales`, { headers: { cookie } })).text();
    assert.match(list, /VOID/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('More offers to void the sale just rung up', async () => {
  const fixture = shop();
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    const till = await (await fetch(`${base}/till/more`, { headers: { cookie } })).text();
    const saleId = fixture.db.prepare('SELECT id FROM sales').get().id;

    assert.match(till, new RegExp(`/sales/${saleId}/void`), 'a void form for the sale just made');
    assert.match(till, /name="manager_pin"/, 'which asks for a manager');
    assert.match(till, /name="reason"/);
  } finally {
    await stopApp(server, fixture.db);
  }
});

// Goods that went back over the counter were never bought, so the customer
// cannot still owe for them. Stock already comes back on a void; the debt has
// to come back with it or the book asks for money the shop is not owed.
test('voiding a credit sale takes the debt off the customer', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    assert.equal(customerBalance(fixture.db, customer), 3500, 'the loaves went on the account');

    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(response.status, 302);
    assert.equal(customerBalance(fixture.db, customer), 0, 'and came off it');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('the reversal is its own entry, and the original charge stays readable', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    // Oldest first here, because the argument is about what was added on top.
    const entries = customerLedger(fixture.db, customer).reverse();
    assert.equal(entries.length, 2, 'the charge is not edited or deleted; a row is added');
    assert.equal(entries[0].type, 'CHARGE');
    assert.equal(entries[0].amount_cents, 3500, 'what was taken, still on the page');

    const reversal = entries[1];
    assert.equal(reversal.type, 'REVERSAL', 'not a payment: the customer handed over nothing');
    assert.equal(reversal.amount_cents, -3500);
    assert.equal(reversal.balance_after_cents, 0, 'the running balance agrees with the sum');
    assert.equal(reversal.sale_id, saleId, 'so the page links the sale that was voided');
    assert.equal(reversal.user_id, fixture.manager, 'the manager who allowed the void');
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('the page calls it a void, not a payment they never made', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    const page = await (await fetch(`${base}/credit/${customer}`, { headers: { cookie } })).text();

    assert.match(page, /Void of sale/, 'the entry says what it is');
    assert.equal(
      (page.match(/Paid/g) ?? []).length,
      0,
      'nothing on the page claims the customer handed money over'
    );
    assert.match(page, /Owes R0\.00/, 'and the balance at the top agrees');
  } finally {
    await stopApp(server, fixture.db);
  }
});

// The whole point, at the till: a capital letter must not stand between a
// manager and a correction.
test('the manager name is taken however it is typed at the till', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/sales/${saleId}/void`, { ...GOOD, manager_name: ' mo ' }, cookie);

    assert.equal(response.status, 302, 'the void goes through');
    assert.equal(customerBalance(fixture.db, customer), 0);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a credit sale cannot be reversed twice', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);
    const again = await post(base, `/sales/${saleId}/void`, GOOD, await signIn(base, 'Suraya', '1111'));

    assert.equal(again.status, 400);
    // Twice would leave the shop owing the customer money they never paid.
    assert.equal(customerBalance(fixture.db, customer), 0);
    assert.equal(customerLedger(fixture.db, customer).length, 2);
  } finally {
    await stopApp(server, fixture.db);
  }
});

// Two cashiers, or a double-tap, can both read COMPLETE before either
// UPDATE lands. SQLite will still run those voids one after the other.
// The second UPDATE must be the thing that stops a second reversal — not
// a SELECT that both of them already passed.
test('overlapping voids cannot reverse credit or stock twice', () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const args = {
    saleId,
    reason: 'Rang up the wrong customer',
    userId: fixture.manager,
    now: '2026-08-22T10:00:00.000Z',
  };

  try {
    assert.equal(voidSale(fixture.db, args), true, 'the first caller voids the sale');
    assert.equal(voidSale(fixture.db, args), false, 'the second loses the UPDATE');

    assert.equal(customerBalance(fixture.db, customer), 0);
    const ledger = customerLedger(fixture.db, customer);
    assert.equal(ledger.filter((row) => row.type === 'CHARGE').length, 1, 'the charge stays');
    assert.equal(ledger.filter((row) => row.type === 'REVERSAL').length, 1, 'one reversal, not two');
    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0, 'stock came back once');
    assert.equal(
      fixture.db.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE type = 'ADJUSTMENT'`).get().n,
      1
    );
    assert.equal(
      fixture.db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'VOID' AND entity_id = ?`).get(saleId)
        .n,
      1
    );
  } finally {
    fixture.db.close();
  }
});

test('two void requests in flight still reverse the account once', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    // Two sign-ins: two tills. The same screen tapped twice is answered by the
    // repeated-request guard before it gets this far.
    const cookie = await signIn(base, 'Suraya', '1111');
    const other = await signIn(base, 'Suraya', '1111');
    const [first, second] = await Promise.all([
      post(base, `/sales/${saleId}/void`, GOOD, cookie),
      post(base, `/sales/${saleId}/void`, GOOD, other),
    ]);

    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [302, 400], 'one void goes through; the other is refused');
    assert.equal(customerBalance(fixture.db, customer), 0);
    assert.equal(customerLedger(fixture.db, customer).filter((row) => row.type === 'REVERSAL').length, 1);
    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0);
    assert.equal(
      fixture.db.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE type = 'ADJUSTMENT'`).get().n,
      1
    );
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a refused void leaves the debt exactly where it was', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, { ...GOOD, manager_pin: '0000' }, cookie);
    await post(base, `/sales/${saleId}/void`, { ...GOOD, reason: '  ' }, cookie);

    assert.equal(customerBalance(fixture.db, customer), 3500);
    assert.equal(customerLedger(fixture.db, customer).length, 1);
  } finally {
    await stopApp(server, fixture.db);
  }
});

// Part cash, part on account. Only the credit part was ever owed, so only the
// credit part comes back off the book.
test('a split sale reverses only what went on the account', async () => {
  const fixture = shop();
  findOrCreateCustomer(fixture.db, { name: 'Thandi' });
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 2),
    payments: [
      { method: 'CASH', amount_cents: 1500 },
      { method: 'CREDIT', amount_cents: 2000, customer_name: 'Thandi' },
    ],
    adjustments: [],
    userId: fixture.cashier,
  });
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    assert.equal(customerBalance(fixture.db, customer), 2000);

    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(customerBalance(fixture.db, customer), 0);
    const reversal = customerLedger(fixture.db, customer)[0];
    assert.equal(reversal.amount_cents, -2000, 'the cash part was never a debt');
  } finally {
    await stopApp(server, fixture.db);
  }
});

// They paid the account down before the mistake was found. Reversing the whole
// charge then leaves the shop owing them, which is exactly what is true.
test('a debt already part paid reverses in full, even below zero', async () => {
  const fixture = shop();
  const saleId = sellOnAccount(fixture);
  const customer = onlyCustomer(fixture.db);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    await post(base, `/credit/${customer}/payment`, { amount: '35.00' }, cookie);
    assert.equal(customerBalance(fixture.db, customer), 0, 'settled in full');

    await post(base, `/sales/${saleId}/void`, GOOD, cookie);

    assert.equal(
      customerBalance(fixture.db, customer),
      -3500,
      'the shop owes them the money they handed over for goods it took back'
    );
  } finally {
    await stopApp(server, fixture.db);
  }
});
