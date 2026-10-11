import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import {
  findOrCreateCustomer,
  recordCharge,
  recordPayment,
  customerBalance,
  creditAgeing,
  statementLines,
} from '../src/lib/credit.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function book() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const user = createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  return { db, user, thandi };
}

// Midday in the shop, so a date never slips a day either side of midnight.
const on = (date) => new Date(`${date}T12:00:00+02:00`);
const TODAY = on('2026-10-12');

test('what is owed is split by how old it is, and payments clear the oldest first', () => {
  const { db, user, thandi } = book();
  recordCharge(db, { customerId: thandi, amountCents: 10000, userId: user, now: on('2026-07-01') });
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: user, now: on('2026-09-01') });
  recordCharge(db, { customerId: thandi, amountCents: 3000, userId: user, now: on('2026-09-25') });
  recordCharge(db, { customerId: thandi, amountCents: 2000, userId: user, now: on('2026-10-10') });
  recordPayment(db, { customerId: thandi, amountCents: 6000, userId: user, now: on('2026-10-11') });

  const ageing = creditAgeing(db, thandi, TODAY);

  assert.deepEqual(ageing, { days0to7: 2000, days8to30: 3000, days31to60: 5000, over60: 4000 });
  assert.equal(
    ageing.days0to7 + ageing.days8to30 + ageing.days31to60 + ageing.over60,
    customerBalance(db, thandi),
    'the buckets add up to the balance'
  );
  db.close();
});

test('the edges: 7 days is this week, 8 is not; 30, 60 and 61 days', () => {
  const { db, user, thandi } = book();
  const cases = [
    ['2026-10-05', 100],
    ['2026-10-04', 200],
    ['2026-09-12', 400],
    ['2026-09-11', 800],
    ['2026-08-13', 1600],
    ['2026-08-12', 3200],
  ];
  for (const [date, cents] of cases) {
    recordCharge(db, { customerId: thandi, amountCents: cents, userId: user, now: on(date) });
  }

  assert.deepEqual(creditAgeing(db, thandi, TODAY), {
    days0to7: 100,
    days8to30: 200 + 400,
    days31to60: 800 + 1600,
    over60: 3200,
  });
  db.close();
});

test('a statement puts an old paper line where it happened, with the balance counted in that order', () => {
  const { db, user, thandi } = book();
  recordCharge(db, { customerId: thandi, amountCents: 3000, userId: user, now: on('2026-10-10') });
  recordCharge(db, { customerId: thandi, amountCents: 10000, userId: user, now: on('2026-08-01') });

  assert.deepEqual(
    statementLines(db, thandi).map((line) => [line.amount_cents, line.balance_cents]),
    [
      [10000, 10000],
      [3000, 13000],
    ]
  );
  db.close();
});

test('somebody who owes nothing has nothing in any bucket', () => {
  const { db, user, thandi } = book();
  recordCharge(db, { customerId: thandi, amountCents: 5000, userId: user, now: on('2026-07-01') });
  recordPayment(db, { customerId: thandi, amountCents: 5000, userId: user, now: on('2026-07-02') });

  assert.deepEqual(creditAgeing(db, thandi, TODAY), { days0to7: 0, days8to30: 0, days31to60: 0, over60: 0 });
  db.close();
});
