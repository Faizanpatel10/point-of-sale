import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatWhen, shopDate, shopTime } from '../src/lib/when.js';

test('shop time is South Africa, so a photo of the book matches the wall clock', () => {
  // 18:42 UTC is 20:42 in Johannesburg. No DST.
  const iso = '2026-08-18T18:42:07.000Z';
  assert.equal(shopDate(iso), '2026-08-18');
  assert.equal(shopTime(iso), '20:42:07');
  assert.equal(formatWhen(iso), '2026-08-18 20:42:07');
});
