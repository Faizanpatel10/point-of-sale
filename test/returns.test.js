import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { stockLevel } from '../src/lib/stock.js';
import { customerBalance, findOrCreateCustomer } from '../src/lib/credit.js';
import { expectedCash, openShift } from '../src/lib/shifts.js';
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

  findOrCreateCustomer(fixture.db, { name: 'Thandi' });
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

const DAY = { from: '2026-08-22T00:00:00.000Z', to: '2026-08-22T23:00:00.000Z', openingFloatCents: 50000 };

const sellOnCard = ({ db, cashier, bread }) =>
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CARD', amount_cents: 1750 }],
    userId: cashier,
    now: new Date('2026-08-22T10:00:00.000Z'),
  });

test('a card sale coming back must say whether the money goes back as cash or on the card', () => {
  const fixture = shop();
  const saleId = sellOnCard(fixture);
  const [line] = linesOf(fixture.db, saleId);
  const back = {
    saleId,
    items: [{ saleItemId: line.id, qty: 1 }],
    reason: 'Stale',
    userId: fixture.manager,
    now: new Date('2026-08-22T12:00:00.000Z'),
  };

  assert.throws(() => returnSale(fixture.db, back), /cash or on the card/i);
  assert.equal(stockLevel(fixture.db, fixture.bread.id), -1, 'nothing came back');

  const refund = returnSale(fixture.db, { ...back, refundMethod: 'CARD' });

  assert.equal(refund.method, 'CARD');
  assert.equal(
    fixture.db.prepare('SELECT method FROM refunds WHERE id = ?').get(refund.id).method,
    'CARD'
  );
  assert.equal(expectedCash(fixture.db, DAY), 50000, 'a card refund takes nothing from the drawer');
  fixture.db.close();
});

test('a card refund cannot exceed what is left from the card payment', () => {
  const fixture = shop();
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 2),
    payments: [
      { method: 'CASH', amount_cents: 3000 },
      { method: 'CARD', amount_cents: 500 },
    ],
    userId: fixture.cashier,
  });
  const [line] = linesOf(fixture.db, saleId);

  assert.throws(
    () =>
      returnSale(fixture.db, {
        saleId,
        items: [{ saleItemId: line.id, qty: 1 }],
        reason: 'One loaf stale',
        userId: fixture.manager,
        refundMethod: 'CARD',
      }),
    /paid by card/i
  );
  assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 0);
  assert.equal(stockLevel(fixture.db, fixture.bread.id), -2, 'nothing came back');
  fixture.db.close();
});

test('earlier card refunds reduce what can still go back on the card', () => {
  const fixture = shop();
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 2),
    payments: [
      { method: 'CASH', amount_cents: 1000 },
      { method: 'CARD', amount_cents: 2500 },
    ],
    userId: fixture.cashier,
  });
  const [line] = linesOf(fixture.db, saleId);
  const back = {
    saleId,
    items: [{ saleItemId: line.id, qty: 1 }],
    reason: 'One loaf stale',
    userId: fixture.manager,
    refundMethod: 'CARD',
  };

  returnSale(fixture.db, back);
  assert.throws(() => returnSale(fixture.db, back), /paid by card/i);
  assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 1);
  assert.equal(stockLevel(fixture.db, fixture.bread.id), -1, 'only one loaf came back');
  fixture.db.close();
});

test('a card sale can be refunded in cash, and then the drawer pays it', () => {
  const fixture = shop();
  const saleId = sellOnCard(fixture);
  const [line] = linesOf(fixture.db, saleId);

  const refund = returnSale(fixture.db, {
    saleId,
    items: [{ saleItemId: line.id, qty: 1 }],
    reason: 'Stale',
    userId: fixture.manager,
    refundMethod: 'CASH',
    now: new Date('2026-08-22T12:00:00.000Z'),
  });

  assert.equal(refund.method, 'CASH');
  assert.equal(expectedCash(fixture.db, DAY), 50000 - 1750);
  fixture.db.close();
});

test('a sale nobody paid by card cannot be refunded to a card', () => {
  const fixture = shop();
  const saleId = sell(fixture, 1);
  const [line] = linesOf(fixture.db, saleId);

  assert.throws(
    () =>
      returnSale(fixture.db, {
        saleId,
        items: [{ saleItemId: line.id, qty: 1 }],
        reason: 'Stale',
        userId: fixture.manager,
        refundMethod: 'CARD',
      }),
    /card/i
  );
  assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 0);
  fixture.db.close();
});

test('returns already in the shop database survive the change that allows card refunds', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-refunds-'));
  const before = join(root, 'before');
  mkdirSync(before);
  for (const name of readdirSync(MIGRATIONS)) {
    if (name.endsWith('.sql') && name < '023') copyFileSync(join(MIGRATIONS, name), join(before, name));
  }

  const db = openDatabase(':memory:');
  try {
    migrate(db, before);
    const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
    const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
    const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
    bread.id = createProduct(db, bread);
    // Written as the shop's code of that time wrote it: today's completeSale
    // fills columns this older schema does not have yet.
    const saleId = db
      .prepare("INSERT INTO sales (sale_number, user_id, datetime, total_cents, status) VALUES ('0001', ?, ?, 3500, 'COMPLETE')")
      .run(cashier, new Date().toISOString()).lastInsertRowid;
    db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents)
       VALUES (?, ?, 'Brown bread', 'EACH', 2, 1750, 'ZER', 3500)`
    ).run(saleId, bread.id);
    db.prepare("INSERT INTO payments (sale_id, method, amount_cents) VALUES (?, 'CASH', 3500)").run(saleId);
    const [line] = linesOf(db, saleId);
    returnSale(db, { saleId, items: [{ saleItemId: line.id, qty: 1 }], reason: 'Stale', userId: manager });
    const refundsBefore = db.prepare('SELECT * FROM refunds').all();
    const itemsBefore = db.prepare('SELECT * FROM refund_items').all();

    migrate(db, MIGRATIONS);

    assert.deepEqual(db.prepare('SELECT * FROM refunds').all(), refundsBefore);
    assert.deepEqual(db.prepare('SELECT * FROM refund_items').all(), itemsBefore);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    assert.throws(
      () => db.prepare('INSERT INTO refund_items (refund_id, sale_item_id, qty, line_total_cents) VALUES (999, ?, 1, 1750)').run(line.id),
      /FOREIGN KEY/,
      'a return line still has to belong to a return'
    );

    const cardSale = sellOnCard({ db, cashier, bread });
    const [cardLine] = linesOf(db, cardSale);
    const refund = returnSale(db, {
      saleId: cardSale,
      items: [{ saleItemId: cardLine.id, qty: 1 }],
      reason: 'Stale',
      userId: manager,
      refundMethod: 'CARD',
    });
    assert.equal(refund.method, 'CARD');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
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
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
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

test('the return screen asks cash or card only when the sale was paid by card', async () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
  const cashSale = sell(fixture, 1);
  const cardSale = sellOnCard(fixture);
  const [line] = linesOf(fixture.db, cardSale);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const cashForm = await (await fetch(`${base}/sales/${cashSale}/return`, { headers: { cookie } })).text();
    assert.doesNotMatch(cashForm, /name="refund_method"/);

    const cardForm = await (await fetch(`${base}/sales/${cardSale}/return`, { headers: { cookie } })).text();
    assert.ok(cardForm.includes('name="refund_method" value="CASH"'));
    assert.ok(cardForm.includes('name="refund_method" value="CARD"'));
    assert.doesNotMatch(cardForm, /checked/, 'nobody is steered to one or the other');

    const fields = {
      [`qty_${line.id}`]: '1',
      reason: 'Stale',
      manager_name: 'Mo',
      manager_pin: '9999',
    };
    const refused = await post(base, `/sales/${cardSale}/return`, fields, cookie);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /cash or on the card/);
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 0);

    const accepted = await post(base, `/sales/${cardSale}/return`, { ...fields, refund_method: 'CARD' }, cookie);
    assert.equal(accepted.status, 302);
    assert.equal(fixture.db.prepare('SELECT method FROM refunds').get().method, 'CARD');
  } finally {
    await stopApp(server, fixture.db);
  }
});

// The till decides how a return on a part-credit sale is split. Without the
// figures on screen the person at the drawer can only guess how much cash to
// hand back, and a wrong guess is a cash-up difference under their name.
test('after a return the sale page says how much went back, and how', async () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0 });
  findOrCreateCustomer(fixture.db, { name: 'Thandi' });
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 2),
    payments: [
      { method: 'CASH', amount_cents: 1500 },
      { method: 'CREDIT', amount_cents: 2000, customer_name: 'Thandi' },
    ],
    userId: fixture.cashier,
  });
  const [line] = linesOf(fixture.db, saleId);
  const { server, base } = await startApp(fixture.db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const receipt = async () => (await fetch(`${base}/sales/${saleId}/receipt`, { headers: { cookie } })).text();
    assert.ok(!(await receipt()).includes('Returned'), 'nothing has come back yet');

    const accepted = await post(
      base,
      `/sales/${saleId}/return`,
      { [`qty_${line.id}`]: '2', reason: 'Stale', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );
    assert.equal(accepted.status, 302);

    const page = await receipt();
    assert.ok(page.includes('Returned'));
    assert.ok(page.includes('R15.00 Cash from the drawer'), 'the cash to hand back');
    assert.ok(page.includes('R20.00 Off the customer'), 'and what came off the account instead');
    assert.ok(page.includes('class="no-print returned"'), 'on the screen only, not on the paper');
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
