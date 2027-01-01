import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { receiveStock, stockLevel } from '../src/lib/stock.js';
import { createUser } from '../src/lib/users.js';
import { openShift, closeShift, expectedCash, expectedCard, currentOpenShift } from '../src/lib/shifts.js';
import { findOrCreateCustomer, customerBalance } from '../src/lib/credit.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale, voidSale } from '../src/lib/sales.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const MANAGER = { manager_name: 'Mo', manager_pin: '9371' };

// A sale is rung in the first shift, that shift is cashed up and closed, and a
// second shift is open. The first cash-up is a signed-off count: whatever
// happens to the sale afterwards must not reach back into it.
function twoShifts() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const manager = createUser(db, { name: 'Mo', pin: '9371', role: 'manager' });
  const productId = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1000 });
  receiveStock(db, { productId, qty: 50, reason: 'seed', userId: manager, now: new Date('2026-12-20T06:00:00Z') });
  const bread = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);

  openShift(db, { userId: cashier, openingFloatCents: 10000, now: new Date('2026-12-20T07:00:00Z') });
  const sell = (qty, payments, at = '2026-12-20T09:00:00Z') =>
    completeSale(db, { cart: addLine([], bread, qty), payments, userId: cashier, now: new Date(at) });
  return {
    db,
    cashier,
    manager,
    productId,
    sell,
    cashUpAndOpenNext() {
      const closed = closeShift(db, {
        countedCashCents: expectedCash(db, { from: '2026-12-20T07:00:00Z', to: '2026-12-20T17:00:00Z', openingFloatCents: 10000 }),
        countedCardCents: 0,
        userId: cashier,
        now: new Date('2026-12-20T17:00:00Z'),
      });
      openShift(db, { userId: cashier, openingFloatCents: 5000, now: new Date('2026-12-21T07:00:00Z') });
      return closed;
    },
  };
}

async function startApp(db) {
  const server = createApp(db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  return { server, base, cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] };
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

const now = () => new Date('2026-12-21T10:00:00Z');
// The return goes through the real route, which stamps the refund with the
// clock at that moment, so the window has to stay open until after now.
const NEXT_WINDOW = { from: '2026-12-21T07:00:00Z', to: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), openingFloatCents: 5000 };

test('a sale from a shift that has been cashed up cannot be voided', () => {
  const { db, manager, productId, sell, cashUpAndOpenNext } = twoShifts();
  const saleId = sell(3, [{ method: 'CASH', amount_cents: 3000 }]);
  cashUpAndOpenNext();

  assert.throws(
    () => voidSale(db, { saleId, reason: 'wrong item', userId: manager, now: now() }),
    (error) => isRefusal(error, 'INVALID') && /cashed up/.test(error.message)
  );
  assert.equal(db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
  assert.equal(stockLevel(db, productId), 47, 'stock is not put back by a refused void');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'VOID'").get().n, 0);
  db.close();
});

test('a sale from the shift that is still open can still be voided', () => {
  const { db, manager, sell } = twoShifts();
  const saleId = sell(2, [{ method: 'CASH', amount_cents: 2000 }]);

  assert.equal(voidSale(db, { saleId, reason: 'wrong item', userId: manager, now: new Date('2026-12-20T09:30:00Z') }), true);
  db.close();
});

test('the void screen says to use Return for a sale from a cashed-up shift', async () => {
  const { db, sell, cashUpAndOpenNext } = twoShifts();
  const saleId = sell(1, [{ method: 'CASH', amount_cents: 1000 }]);
  cashUpAndOpenNext();
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, `/sales/${saleId}/void`, { reason: 'mistake', ...MANAGER }, cookie);
    const html = await response.text();

    assert.equal(response.status, 400);
    assert.match(html, /cashed up/);
    assert.match(html, /Return/);
    assert.equal(db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
  } finally {
    await stopApp(server, db);
  }
});

test('returning a cashed-up shift sale takes the cash out of the current shift and leaves the old cash-up alone', async () => {
  const { db, manager, productId, sell, cashUpAndOpenNext } = twoShifts();
  const saleId = sell(3, [{ method: 'CASH', amount_cents: 3000 }]);
  const closed = cashUpAndOpenNext();
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, `/sales/${saleId}/return`, { reason: 'bought twice', ...MANAGER, [`qty_${lineId}`]: '3' }, cookie);
    assert.equal(response.status, 302);

    // The refund lands in today's drawer.
    const refund = db.prepare('SELECT method, amount_cents, user_id FROM refunds WHERE sale_id = ?').get(saleId);
    assert.deepEqual(refund, { method: 'CASH', amount_cents: 3000, user_id: manager });
    assert.equal(expectedCash(db, NEXT_WINDOW), 5000 - 3000);

    // Yesterday's count is exactly what was signed off, and the sale is still on the books.
    assert.deepEqual(
      db.prepare('SELECT expected_cash_cents, counted_cash_cents, variance_cents FROM shifts WHERE id = ?').get(closed.id),
      { expected_cash_cents: 13000, counted_cash_cents: 13000, variance_cents: 0 }
    );
    assert.equal(db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
    assert.equal(stockLevel(db, productId), 50, 'the goods are back on the shelf');

    // And somebody can find the link between the two: sale, old cash-up, who, how much.
    const audit = db.prepare("SELECT user_id, entity_id, after FROM audit_log WHERE action = 'RETURN_CLOSED_SHIFT'").all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].user_id, manager);
    assert.equal(audit[0].entity_id, saleId);
    assert.deepEqual(JSON.parse(audit[0].after), {
      sale_number: '0001',
      shift_id: closed.id,
      amount_cents: 3000,
      reason: 'bought twice',
    });
  } finally {
    await stopApp(server, db);
  }
});

test('a return in the shift the sale was made in leaves no closed-shift record', async () => {
  const { db, sell } = twoShifts();
  const saleId = sell(1, [{ method: 'CASH', amount_cents: 1000 }]);
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/sales/${saleId}/return`, { reason: 'changed mind', ...MANAGER, [`qty_${lineId}`]: '1' }, cookie);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'RETURN_CLOSED_SHIFT'").get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a split cash, card, EFT and credit sale from a cashed-up shift comes back across the right accounts', async () => {
  const { db, manager, productId, sell, cashUpAndOpenNext } = twoShifts();
  findOrCreateCustomer(db, { name: 'Thandi', creditLimitCents: null });
  const saleId = sell(4, [
    { method: 'CASH', amount_cents: 1000 },
    { method: 'CARD', amount_cents: 1000 },
    { method: 'EFT', amount_cents: 1000 },
    { method: 'CREDIT', amount_cents: 1000, customer_name: 'Thandi' },
  ]);
  const thandi = db.prepare("SELECT id FROM customers WHERE name = 'Thandi'").get().id;
  cashUpAndOpenNext();
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(
      base,
      `/sales/${saleId}/return`,
      { reason: 'customer left', refund_method: 'CASH', ...MANAGER, [`qty_${lineId}`]: '4' },
      cookie
    );
    assert.equal(response.status, 302);

    assert.deepEqual(db.prepare('SELECT method, amount_cents FROM refunds ORDER BY id').all(), [
      { method: 'CASH', amount_cents: 3000 },
      { method: 'CREDIT', amount_cents: 1000 },
    ]);
    assert.equal(customerBalance(db, thandi), 0, 'the account is put right');
    assert.equal(stockLevel(db, productId), 50);
    assert.equal(expectedCash(db, NEXT_WINDOW), 5000 - 3000, 'cash, card and EFT parts all leave through the drawer');
    assert.equal(expectedCard(db, { from: NEXT_WINDOW.from, to: NEXT_WINDOW.to }), 0, 'nothing went back on the machine');
    assert.equal(db.prepare('SELECT status FROM sales WHERE id = ?').get(saleId).status, 'COMPLETE');
    assert.ok(manager);
  } finally {
    await stopApp(server, db);
  }
});

test('the card part of a cashed-up sale can go back on the machine and comes off the current shift card total', async () => {
  const { db, sell, cashUpAndOpenNext } = twoShifts();
  const saleId = sell(2, [{ method: 'CARD', amount_cents: 2000 }]);
  cashUpAndOpenNext();
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, `/sales/${saleId}/return`, { reason: 'declined', refund_method: 'CARD', ...MANAGER, [`qty_${lineId}`]: '2' }, cookie);

    assert.equal(expectedCard(db, { from: NEXT_WINDOW.from, to: NEXT_WINDOW.to }), -2000);
    assert.equal(expectedCash(db, NEXT_WINDOW), 5000, 'the drawer is untouched');
  } finally {
    await stopApp(server, db);
  }
});

test('goods cannot be returned while no till is open, because the cash would belong to no cash-up', async () => {
  const { db, sell, cashUpAndOpenNext } = twoShifts();
  const saleId = sell(1, [{ method: 'CASH', amount_cents: 1000 }]);
  cashUpAndOpenNext();
  const open = currentOpenShift(db);
  db.prepare('UPDATE shifts SET closed_at = ?, counted_cash_cents = 0, expected_cash_cents = 0, variance_cents = 0 WHERE id = ?').run(
    '2026-12-21T08:00:00Z',
    open.id
  );
  const lineId = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId).id;
  const { server, base, cookie } = await startApp(db);

  try {
    const response = await post(base, `/sales/${saleId}/return`, { reason: 'late', ...MANAGER, [`qty_${lineId}`]: '1' }, cookie);

    assert.equal(response.status, 400);
    assert.match(await response.text(), /till is not open/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});
