import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weightLineTotal } from '../src/lib/weight.js';

test('weightLineTotal(3500, 1400) returns 4900', () => {
  assert.equal(weightLineTotal(3500, 1400), 4900);
});
