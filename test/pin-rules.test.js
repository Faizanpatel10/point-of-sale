import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinProblem } from '../src/lib/pin.js';

test('a PIN of four or more digits that is not obvious is accepted', () => {
  for (const pin of ['4917', '8302', '57391', '204816']) {
    assert.equal(pinProblem(pin), null, pin);
  }
});

test('a PIN that is short or not all digits is refused', () => {
  for (const pin of ['', '491', '49a7', '49 17', ' 4917', undefined]) {
    assert.equal(pinProblem(pin), 'short', String(pin));
  }
});

test('a PIN anyone would guess first is refused', () => {
  for (const pin of ['0000', '1111', '9999', '1234', '4321', '0123', '3456', '9876', '123456', '1212', '6969', '121212']) {
    assert.equal(pinProblem(pin), 'obvious', pin);
  }
});
