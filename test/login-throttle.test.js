import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isLocked,
  recordFailure,
  clearFailures,
  resetLoginThrottle,
} from '../src/lib/login-throttle.js';

test('five failures lock the key for a minute', () => {
  resetLoginThrottle();
  const now = 1_000_000;

  for (let i = 0; i < 4; i++) {
    assert.equal(isLocked('till', now), false);
    recordFailure('till', { now, limit: 5, lockMs: 60_000 });
  }

  assert.equal(isLocked('till', now), false, 'four wrong PINs are still allowed');
  recordFailure('till', { now, limit: 5, lockMs: 60_000 });
  assert.equal(isLocked('till', now), true, 'the fifth locks');
  assert.equal(isLocked('till', now + 59_999), true);
  assert.equal(isLocked('till', now + 60_000), false, 'then unlocks');
});

test('a successful sign-in clears the count', () => {
  resetLoginThrottle();
  const now = 2_000_000;

  for (let i = 0; i < 4; i++) recordFailure('till', { now, limit: 5, lockMs: 60_000 });
  clearFailures('till');

  for (let i = 0; i < 4; i++) recordFailure('till', { now, limit: 5, lockMs: 60_000 });
  assert.equal(isLocked('till', now), false, 'failures before the success do not count');
});

test('different keys are counted separately', () => {
  resetLoginThrottle();
  const now = 3_000_000;

  for (let i = 0; i < 5; i++) recordFailure('a', { now, limit: 5, lockMs: 60_000 });
  assert.equal(isLocked('a', now), true);
  assert.equal(isLocked('b', now), false);
});
