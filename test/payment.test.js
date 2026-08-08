import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paymentsTotal, isBalanced, changeDue } from '../src/lib/payment.js';

// No surcharge tests and no surcharge fields anywhere in here: card
// surcharging is prohibited in South Africa (PASA rules, the card scheme
// rules, and s23 of the Consumer Protection Act). A card payment is just a
// payment.

const cash = (amount) => ({ method: 'CASH', amount_cents: amount });

test('paymentsTotal sums the amounts across every method', () => {
  const payments = [cash(5000), { method: 'CARD', amount_cents: 5000 }];

  assert.equal(paymentsTotal(payments), 10000);
});

test('paymentsTotal counts the amount alone, even on a row with a stray surcharge field', () => {
  // Surcharging was removed from this system. If an old object with the field
  // ever resurfaces, the money it names must not appear from nowhere.
  assert.equal(paymentsTotal([{ method: 'CARD', amount_cents: 5000, surcharge_cents: 150 }]), 5000);
});

test('paymentsTotal of no payments is 0', () => {
  assert.equal(paymentsTotal([]), 0);
});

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

test('a split payment balances when its parts make the total', () => {
  const payments = [cash(4000), { method: 'CARD', amount_cents: 6000 }];

  assert.equal(isBalanced(10000, payments, []), true);
});

test('an adjustment makes up the part that was not collected', () => {
  // R49.50 owed, the customer hands over R48, and R1.50 is rounded away.
  assert.equal(isBalanced(4950, [cash(4800)], [{ type: 'ROUNDING', amount_cents: 150 }]), true);
});

test('a giveaway settles the whole total with no payment at all', () => {
  assert.equal(isBalanced(1750, [], [{ type: 'GIVEAWAY', amount_cents: 1750 }]), true);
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
