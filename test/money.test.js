import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRands } from '../src/lib/money.js';

test('parseRands("49.90") returns 4990', () => {
  assert.equal(parseRands('49.90'), 4990);
});
