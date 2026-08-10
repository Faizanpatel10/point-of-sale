import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRands,
  formatRands,
  addPercentage,
  sumCents,
  roundToFiveCents,
} from '../src/lib/money.js';

test('parseRands("49.90") returns 4990', () => {
  assert.equal(parseRands('49.90'), 4990);
});

test('formatRands(4990) returns "R49.90"', () => {
  assert.equal(formatRands(4990), 'R49.90');
});

test('formatRands(0) returns "R0.00"', () => {
  assert.equal(formatRands(0), 'R0.00');
});

test('formatRands(5) returns "R0.05"', () => {
  assert.equal(formatRands(5), 'R0.05');
});

// A credit balance can go negative when the shop owes the customer (or after
// an overpayment). Math.floor(-50/100) is -1 in JavaScript, so a naive
// implementation prints "R-1.-50". The sign belongs once, in front.
test('formatRands(-50) returns "R-0.50"', () => {
  assert.equal(formatRands(-50), 'R-0.50');
});

test('formatRands(-4990) returns "R-49.90"', () => {
  assert.equal(formatRands(-4990), 'R-49.90');
});

test('parseRands("49.9") returns 4990', () => {
  assert.equal(parseRands('49.9'), 4990);
});

test('parseRands("49") returns 4900', () => {
  assert.equal(parseRands('49'), 4900);
});

test('parseRands("R49.90") returns 4990', () => {
  assert.equal(parseRands('R49.90'), 4990);
});

test('parseRands("abc") throws', () => {
  assert.throws(() => parseRands('abc'));
});

test('parseRands("49.999") throws', () => {
  assert.throws(() => parseRands('49.999'));
});

test('addPercentage(10000, 3) returns 10300', () => {
  assert.equal(addPercentage(10000, 3), 10300);
});

test('addPercentage(4990, 3) returns 5140', () => {
  assert.equal(addPercentage(4990, 3), 5140);
});

test('addPercentage(1, 3) returns 1', () => {
  assert.equal(addPercentage(1, 3), 1);
});

test('sumCents([1990, 2500, 5]) returns 4495', () => {
  assert.equal(sumCents([1990, 2500, 5]), 4495);
});

test('sumCents([]) returns 0', () => {
  assert.equal(sumCents([]), 0);
});

// Cash rounds to the nearest 5c because the smallest coin is 5c. Nearest, not
// down: over a day the difference nets toward zero instead of leaking.
test('roundToFiveCents goes to the nearest five', () => {
  assert.equal(roundToFiveCents(1750), 1750, 'already there');
  assert.equal(roundToFiveCents(1748), 1750, '3 and 4 go up');
  assert.equal(roundToFiveCents(1747), 1745, '1 and 2 go down');
  assert.equal(roundToFiveCents(1746), 1745);
  assert.equal(roundToFiveCents(1749), 1750);
  assert.equal(roundToFiveCents(0), 0);
});
