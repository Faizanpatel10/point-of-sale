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
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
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

    const again = await post(base, `/sales/${saleId}/void`, GOOD, cookie);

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
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/tender', { exact: '1' }, cookie);
    await post(base, '/till/pay', { method: 'CASH' }, cookie);

    const till = await (await fetch(`${base}/till/more`)).text();
    const saleId = fixture.db.prepare('SELECT id FROM sales').get().id;

    assert.match(till, new RegExp(`/sales/${saleId}/void`), 'a void form for the sale just made');
    assert.match(till, /name="manager_pin"/, 'which asks for a manager');
    assert.match(till, /name="reason"/);
  } finally {
    await stopApp(server, fixture.db);
  }
});
