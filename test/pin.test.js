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

test('hashing the same PIN twice produces different hashes', () => {
  const first = hashPin('1234');
  const second = hashPin('1234');
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
});
