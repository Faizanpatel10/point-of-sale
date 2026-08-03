import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { cardSurcharge, paymentsTotal, isBalanced, changeDue } from '../src/lib/payment.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

test('cardSurcharge is the percentage on top, not the new total', () => {
  assert.equal(cardSurcharge(10000, 3), 300);
  assert.equal(cardSurcharge(4950, 3), 149, 'R49.50 at 3% is 148.5c, rounded half up');
});

test('cardSurcharge on nothing is nothing', () => {
  assert.equal(cardSurcharge(0, 3), 0);
});

test('cardSurcharge takes the rate rather than knowing it', () => {
  // The rate is a setting. Hardcoding 3 here would mean a provider change
  // required a code change.
  assert.equal(cardSurcharge(10000, 0), 0, 'a shop that absorbs the fee');
  assert.equal(cardSurcharge(10000, 5), 500);
});

test('cardSurcharge uses the rate seeded in settings', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);

  const rate = db
    .prepare('SELECT CAST(value AS INTEGER) AS value FROM settings WHERE key = ?')
    .get('card_surcharge_percent').value;

  assert.equal(cardSurcharge(10000, rate), 300);
  db.close();
});

test('paymentsTotal sums the amounts and their surcharges', () => {
  const payments = [
    { method: 'CASH', amount_cents: 5000, surcharge_cents: 0 },
    { method: 'CARD', amount_cents: 5000, surcharge_cents: 150 },
  ];

  assert.equal(paymentsTotal(payments), 10150);
});

test('paymentsTotal treats a missing surcharge as zero', () => {
  // Cash and EFT rows are written without one, matching the column default.
  assert.equal(paymentsTotal([{ method: 'CASH', amount_cents: 5000 }]), 5000);
});

test('paymentsTotal of no payments is 0', () => {
  assert.equal(paymentsTotal([]), 0);
});

const cash = (amount) => ({ method: 'CASH', amount_cents: amount, surcharge_cents: 0 });

test('isBalanced is true when the payment matches the total exactly', () => {
  assert.equal(isBalanced(4950, [cash(4950)], []), true);
});

test('isBalanced is false one cent short', () => {
  assert.equal(isBalanced(4950, [cash(4949)], []), false);
});

test('isBalanced is false one cent over', () => {
  // Over is as wrong as under. Money the till cannot account for is money
  // nobody can explain at cash-up.
  assert.equal(isBalanced(4950, [cash(4951)], []), false);
});

test('an adjustment makes up the part that was not collected', () => {
  // R49.50 owed, the customer hands over R48, and R1.50 is rounded away.
  assert.equal(isBalanced(4950, [cash(4800)], [{ type: 'ROUNDING', amount_cents: 150 }]), true);
});

test('a giveaway settles the whole total with no payment at all', () => {
  assert.equal(isBalanced(1750, [], [{ type: 'GIVEAWAY', amount_cents: 1750 }]), true);
});

test('isBalanced counts a card surcharge as part of what was paid', () => {
  const payments = [cash(5000), { method: 'CARD', amount_cents: 5000, surcharge_cents: 150 }];

  assert.equal(isBalanced(10150, payments, []), true);
  assert.equal(isBalanced(10000, payments, []), false, 'the surcharge is not free money');
});

test('an empty sale is not balanced against a total', () => {
  assert.equal(isBalanced(1000, [], []), false);
});

test('changeDue is what goes back to the customer', () => {
  assert.equal(changeDue(5000, 4950), 50);
});

test('changeDue is 0 when the money is exact', () => {
  assert.equal(changeDue(4950, 4950), 0);
});

test('changeDue throws when the cash does not cover it', () => {
  // Returning a negative would read as change owed to the shop and could be
  // handed to the customer as a number.
  assert.throws(() => changeDue(4900, 4950), /cash/i);
});
