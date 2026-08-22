import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { openShift, closeShift, currentOpenShift, expectedCash } from '../src/lib/shifts.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = {
    id: createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 }),
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  };
  return { db, cashier, bread };
}

const sellCash = ({ db, cashier, bread }, amountCents = 1750, now) =>
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: amountCents }],
    adjustments: amountCents === 1750 ? [] : [{ type: 'DISCOUNT', amount_cents: 1750 - amountCents, reason: 'known', authorised_by: cashier }],
    userId: cashier,
    now,
  });

test('the shifts table holds a float, a count, and the difference', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);

  const columns = db.prepare('PRAGMA table_info(shifts)').all().map((row) => row.name);
  for (const column of [
    'user_id',
    'opened_at',
    'opening_float_cents',
    'closed_at',
    'counted_cash_cents',
    'expected_cash_cents',
    'variance_cents',
  ]) {
    assert.ok(columns.includes(column), column);
  }
  db.close();
});

test('expected cash is the float plus what the drawer took in cash', () => {
  const fixture = shop();
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50000, now: opened });

  sellCash(fixture, 1750, new Date('2026-08-22T08:00:00.000Z'));
  sellCash(fixture, 1750, new Date('2026-08-22T09:00:00.000Z'));

  assert.equal(
    expectedCash(fixture.db, {
      from: opened.toISOString(),
      to: '2026-08-22T18:00:00.000Z',
      openingFloatCents: 50000,
    }),
    53500
  );
  fixture.db.close();
});

test('card and credit do not count as cash in the drawer', () => {
  const fixture = shop();
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50000, now: opened });

  completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 1),
    payments: [{ method: 'CARD', amount_cents: 1750 }],
    adjustments: [],
    userId: fixture.cashier,
    now: new Date('2026-08-22T08:00:00.000Z'),
  });
  completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 1),
    payments: [
      { method: 'CASH', amount_cents: 750 },
      { method: 'CREDIT', amount_cents: 1000, customer_name: 'Thandi' },
    ],
    adjustments: [],
    userId: fixture.cashier,
    now: new Date('2026-08-22T09:00:00.000Z'),
  });

  assert.equal(
    expectedCash(fixture.db, {
      from: opened.toISOString(),
      to: '2026-08-22T18:00:00.000Z',
      openingFloatCents: 50000,
    }),
    50750
  );
  fixture.db.close();
});

test('a discount is already in the cash amount, so it is not subtracted again', () => {
  const fixture = shop();
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0, now: opened });

  sellCash(fixture, 1500, new Date('2026-08-22T08:00:00.000Z'));

  assert.equal(
    expectedCash(fixture.db, {
      from: opened.toISOString(),
      to: '2026-08-22T18:00:00.000Z',
      openingFloatCents: 0,
    }),
    1500
  );
  fixture.db.close();
});

test('cash from a voided sale is not still in the drawer', () => {
  const fixture = shop();
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50000, now: opened });

  const saleId = sellCash(fixture, 1750, new Date('2026-08-22T08:00:00.000Z'));
  fixture.db.prepare("UPDATE sales SET status = 'VOID' WHERE id = ?").run(saleId);

  assert.equal(
    expectedCash(fixture.db, {
      from: opened.toISOString(),
      to: '2026-08-22T18:00:00.000Z',
      openingFloatCents: 50000,
    }),
    50000
  );
  fixture.db.close();
});

test('a sale before the shift opened is not this shift\'s cash', () => {
  const fixture = shop();
  sellCash(fixture, 1750, new Date('2026-08-22T06:00:00.000Z'));
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50000, now: opened });

  assert.equal(
    expectedCash(fixture.db, {
      from: opened.toISOString(),
      to: '2026-08-22T18:00:00.000Z',
      openingFloatCents: 50000,
    }),
    50000
  );
  fixture.db.close();
});

test('opening a shift records the float and who opened it', () => {
  const fixture = shop();
  const id = openShift(fixture.db, {
    userId: fixture.cashier,
    openingFloatCents: 50000,
    now: new Date('2026-08-22T07:00:00.000Z'),
  });

  const shift = currentOpenShift(fixture.db);
  assert.equal(shift.id, id);
  assert.equal(shift.user_id, fixture.cashier);
  assert.equal(shift.opening_float_cents, 50000);
  assert.equal(shift.closed_at, null);
  fixture.db.close();
});

test('a second open is refused while one is still open', () => {
  const fixture = shop();
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 0, now: new Date() });

  assert.throws(
    () => openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 100, now: new Date() }),
    /already open/
  );
  fixture.db.close();
});

test('a float that is not a whole number of cents is refused', () => {
  const fixture = shop();
  assert.throws(
    () => openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50.5, now: new Date() }),
    /cents/
  );
  assert.throws(
    () => openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: -1, now: new Date() }),
    /cents/
  );
  fixture.db.close();
});

test('closing stores counted, expected, and the difference', () => {
  const fixture = shop();
  const opened = new Date('2026-08-22T07:00:00.000Z');
  openShift(fixture.db, { userId: fixture.cashier, openingFloatCents: 50000, now: opened });
  sellCash(fixture, 1750, new Date('2026-08-22T08:00:00.000Z'));

  const closed = closeShift(fixture.db, {
    countedCashCents: 51000,
    now: new Date('2026-08-22T18:00:00.000Z'),
  });

  assert.equal(closed.counted_cash_cents, 51000);
  assert.equal(closed.expected_cash_cents, 51750);
  assert.equal(closed.variance_cents, -750, 'counted minus expected: a shortage is negative');
  assert.equal(currentOpenShift(fixture.db), null);
  fixture.db.close();
});

test('closing when nothing is open is refused', () => {
  const fixture = shop();
  assert.throws(() => closeShift(fixture.db, { countedCashCents: 0, now: new Date() }), /not open/);
  fixture.db.close();
});
