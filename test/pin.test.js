import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPin, verifyPin } from '../src/lib/pin.js';

test('verifyPin accepts the correct PIN', () => {
  const { hash, salt } = hashPin('1234');
  assert.equal(verifyPin('1234', hash, salt), true);
});

test('verifyPin rejects a wrong PIN', () => {
  const { hash, salt } = hashPin('1234');
  assert.equal(verifyPin('9999', hash, salt), false);
});
