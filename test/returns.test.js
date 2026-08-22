import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { stockLevel } from '../src/lib/stock.js';
import { customerBalance } from '../src/lib/credit.js';
import { expectedCash } from '../src/lib/shifts.js';
import { returnSale } from '../src/lib/returns.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const bread = {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, cashier, manager, bread };
}

const sell = ({ db, cashier, bread }, quantity = 2) =>
  completeSale(db, {
    cart: addLine([], bread, quantity),
    payments: [{ method: 'CASH', amount_cents: 1750 * quantity }],
    userId: cashier,
  });

const linesOf = (db, saleId) =>
  db.prepare('SELECT id, qty FROM sale_items WHERE sale_id = ? ORDER BY id').all(saleId);

test('returning goods puts stock back and leaves the original sale complete', () => {
  const fixture = shop();
  const saleId = sell(fixture, 2);
  const [line] = linesOf(fixture.db, saleId);

  const refund = returnSale(fixture.db, {
    saleId,
    items: [{ saleItemId: line.id, qty: 2 }],
    reason: 'Stale',
    userId: fixture.manager,
  });

  const sale = fixture.db.prepare('SELECT status, total_cents FROM sales WHERE id = ?').get(saleId);
  assert.equal(sale.status, 'COMPLETE');
  assert.equal(sale.total_cents, 3500);
  assert.equal(stockLevel(fixture.db, fixture.bread.id), 0);
  assert.equal(refund.amount_cents, 3500);
  assert.equal(refund.method, 'CASH');
  fixture.db.close();
});

test('a line can come back in part, and the rest stays sold', () => {
  const fixture = shop();
  const saleId = sell(fixture, 2);
  const [line] = linesOf(fixture.db, saleId);

  returnSale(fixture.db, {
    saleId,
    items: [{ saleItemId: line.id, qty: 1 }],
    reason: 'One loaf crushed',
    userId: fixture.manager,
  });

  assert.equal(stockLevel(fixture.db, fixture.bread.id), -1);
  assert.equal(
    fixture.db.prepare('SELECT amount_cents FROM refunds WHERE sale_id = ?').get(saleId).amount_cents,
    1750
  );
  fixture.db.close();
});

test('returning more than was sold, or a voided sale, is refused', () => {
  const fixture = shop();
  const saleId = sell(fixture, 1);
  const [line] = linesOf(fixture.db, saleId);

  assert.throws(
    () =>
      returnSale(fixture.db, {
        saleId,
        items: [{ saleItemId: line.id, qty: 2 }],
        reason: 'Too many',
        userId: fixture.manager,
      }),
    /more than/
  );

  fixture.db.prepare("UPDATE sales SET status = 'VOID' WHERE id = ?").run(saleId);
  assert.throws(
    () =>
      returnSale(fixture.db, {
        saleId,
        items: [{ saleItemId: line.id, qty: 1 }],
        reason: 'After a void',
        userId: fixture.manager,
      }),
    /void/i
  );
  assert.equal(stockLevel(fixture.db, fixture.bread.id), -1, 'nothing came back');
  fixture.db.close();
});

test('a second return cannot take what the first already took', () => {
  const fixture = shop();
  const saleId = sell(fixture, 2);
  const [line] = linesOf(fixture.db, saleId);
  const again = {
    saleId,
    items: [{ saleItemId: line.id, qty: 2 }],
    reason: 'Again',
    userId: fixture.manager,
  };

  returnSale(fixture.db, {
    saleId,
    items: [{ saleItemId: line.id, qty: 2 }],
    reason: 'Stale',
    userId: fixture.manager,
  });

  assert.throws(() => returnSale(fixture.db, again), /more than/);
  fixture.db.close();
});

test('a discounted sale refunds what was paid, not the shelf total', () => {
  const fixture = shop();
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 2),
    payments: [{ method: 'CASH', amount_cents: 3000 }],
    adjustments: [
      { type: 'DISCOUNT', amount_cents: 500, reason: 'Regular', authorised_by: fixture.manager },
    ],
    userId: fixture.cashier,
  });
  const [line] = linesOf(fixture.db, saleId);

  const refund = returnSale(fixture.db, {
    saleId,
    items: [{ saleItemId: line.id, qty: 2 }],
    reason: 'Changed mind',
    userId: fixture.manager,
  });

  assert.equal(refund.amount_cents, 3000);
  fixture.db.close();
});

test('cash back comes out of the drawer; credit comes off the account', () => {
  const fixture = shop();
  const cashId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: fixture.cashier,
    now: new Date('2026-08-22T10:00:00.000Z'),
  });
  const [cashLine] = linesOf(fixture.db, cashId);
  returnSale(fixture.db, {
    saleId: cashId,
    items: [{ saleItemId: cashLine.id, qty: 1 }],
    reason: 'Stale',
    userId: fixture.manager,
    now: new Date('2026-08-22T12:00:00.000Z'),
  });

  assert.equal(
    expectedCash(fixture.db, {
      from: '2026-08-22T00:00:00.000Z',
      to: '2026-08-22T23:00:00.000Z',
      openingFloatCents: 50000,
    }),
    50000,
    'the loaf\'s cash went in and came back out'
  );

  const creditId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 1),
    payments: [{ method: 'CREDIT', amount_cents: 1750, customer_name: 'Thandi' }],
    userId: fixture.cashier,
  });
  const customer = fixture.db.prepare('SELECT id FROM customers').get().id;
  assert.equal(customerBalance(fixture.db, customer), 1750);

  const [creditLine] = linesOf(fixture.db, creditId);
  const refund = returnSale(fixture.db, {
    saleId: creditId,
    items: [{ saleItemId: creditLine.id, qty: 1 }],
    reason: 'Brought back',
    userId: fixture.manager,
  });

  assert.equal(refund.method, 'CREDIT');
  assert.equal(customerBalance(fixture.db, customer), 0);
  fixture.db.close();
});

test('a reason is required', () => {
  const fixture = shop();
  const saleId = sell(fixture, 1);
  const [line] = linesOf(fixture.db, saleId);

  assert.throws(
    () =>
      returnSale(fixture.db, {
        saleId,
        items: [{ saleItemId: line.id, qty: 1 }],
        reason: '  ',
        userId: fixture.manager,
      }),
    /reason/i
  );
  fixture.db.close();
});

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

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('a manager can take a return at the counter, and a wrong PIN moves nothing', async () => {
  const fixture = shop();
  const saleId = sell(fixture, 2);
  const [line] = linesOf(fixture.db, saleId);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const form = await fetch(`${base}/sales/${saleId}/return`, { headers: { cookie } });
    assert.equal(form.status, 200);
    assert.match(await form.text(), /name="reason"/);

    const list = await (await fetch(`${base}/sales`, { headers: { cookie } })).text();
    assert.match(list, new RegExp(`/sales/${saleId}/return`));

    const refused = await post(
      base,
      `/sales/${saleId}/return`,
      {
        [`qty_${line.id}`]: '2',
        reason: 'Stale',
        manager_name: 'Mo',
        manager_pin: '0000',
      },
      cookie
    );
    assert.equal(refused.status, 401);
    assert.equal(stockLevel(fixture.db, fixture.bread.id), -2);

    const accepted = await post(
      base,
      `/sales/${saleId}/return`,
      {
        [`qty_${line.id}`]: '2',
        reason: 'Stale',
        manager_name: 'Mo',
        manager_pin: '9999',
      },
      cookie
    );
    assert.equal(accepted.status, 302);
    assert.equal(stockLevel(fixture.db, fixture.bread.id), 0);
  } finally {
    await stopApp(server, fixture.db);
  }
});

test('a return is not open to someone who has not signed in', async () => {
  const fixture = shop();
  const saleId = sell(fixture, 1);
  const { server, base } = await startApp(fixture.db);

  try {
    const get = await fetch(`${base}/sales/${saleId}/return`, { redirect: 'manual' });
    assert.equal(get.status, 302);
    assert.equal(get.headers.get('location'), '/login');
  } finally {
    await stopApp(server, fixture.db);
  }
});
