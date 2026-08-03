import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { cardSurcharge, paymentsTotal } from '../src/lib/payment.js';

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
