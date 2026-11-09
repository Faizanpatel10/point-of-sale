import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vatInPriceCents } from '../src/lib/vat.js';

test('a standard-rated price carries 15/115 of itself as VAT', () => {
  assert.equal(vatInPriceCents(11500, 'STD'), 1500);
  assert.equal(vatInPriceCents(2299, 'STD'), 300, '299.87c rounds up to 300c');
  assert.equal(vatInPriceCents(100, 'STD'), 13, '13.04c rounds down to 13c');
});

// 15/115 is 3/23, and 3x/23 is never exactly half a cent for whole x, so the
// only question is the nearest cent either side.
test('VAT rounds to the nearest cent', () => {
  assert.equal(vatInPriceCents(11, 'STD'), 1, '1.43c');
  assert.equal(vatInPriceCents(12, 'STD'), 2, '1.57c');
  assert.equal(vatInPriceCents(500001, 'STD'), 65218, '65217.52c');
});

test('zero-rated and exempt prices carry no VAT', () => {
  assert.equal(vatInPriceCents(11500, 'ZER'), 0);
  assert.equal(vatInPriceCents(11500, 'EXE'), 0);
});

test('an unknown VAT code is refused, never guessed', () => {
  assert.throws(() => vatInPriceCents(11500, ''), /VAT code/);
  assert.throws(() => vatInPriceCents(11500, undefined), /VAT code/);
});
