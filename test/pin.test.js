import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPin, verifyPin } from '../src/lib/pin.js';

test('verifyPin accepts the correct PIN', () => {
  const { hash, salt } = hashPin('1234');
  assert.equal(verifyPin('1234', hash, salt), true);
});
