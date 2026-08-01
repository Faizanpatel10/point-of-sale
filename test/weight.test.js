import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weightLineTotal, parseWeight } from '../src/lib/weight.js';

test('weightLineTotal(3500, 1400) returns 4900', () => {
  assert.equal(weightLineTotal(3500, 1400), 4900);
});

test('parseWeight("1.4") returns 1400 grams', () => {
  assert.equal(parseWeight('1.4'), 1400);
});

test('parseWeight("0.05") returns 50 grams', () => {
  assert.equal(parseWeight('0.05'), 50);
});

test('parseWeight("abc") throws', () => {
  assert.throws(() => parseWeight('abc'));
});

test('weightLineTotal(3500, 0) returns 0', () => {
  assert.equal(weightLineTotal(3500, 0), 0);
});

test('weightLineTotal(3500, 1) returns 4', () => {
  // One gram at R35.00/kg is 3.5c, which rounds half up to 4c.
  assert.equal(weightLineTotal(3500, 1), 4);
});

test('weightLineTotal(3500, 999999) does not overflow', () => {
  // 3 499 996 500 / 1000 = 3 499 996.5, half up to 3 499 997.
  const total = weightLineTotal(3500, 999999);
  assert.equal(total, 3499997);
  assert.ok(Number.isSafeInteger(total));
});
