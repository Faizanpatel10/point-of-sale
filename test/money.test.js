import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRands, formatRands, addPercentage, sumCents } from '../src/lib/money.js';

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
