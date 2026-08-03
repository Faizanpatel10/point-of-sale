import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLine } from '../src/lib/cart.js';

// Plain objects, not database rows: the cart never touches SQLite.
const BREAD = {
  id: 1,
  name: 'Brown bread',
  sell_by: 'EACH',
  vat_code: 'ZER',
  price_cents: 1750,
};

test('addLine appends a line with the line total in cents', () => {
  const cart = addLine([], BREAD, 2);

  assert.equal(cart.length, 1);
  assert.equal(cart[0].qty, 2);
  assert.equal(cart[0].unit_price_cents, 1750);
  assert.equal(cart[0].line_total_cents, 3500);
});

test('addLine leaves the cart it was given untouched', () => {
  const before = [];
  const after = addLine(before, BREAD, 1);

  assert.equal(before.length, 0, 'the original cart is not mutated');
  assert.equal(after.length, 1);
});

test('every line copies the product name as its description', () => {
  // A snapshot, not a reference: renaming the product later must not rewrite
  // what a past receipt says was sold.
  const cart = addLine([], BREAD, 1);

  assert.equal(cart[0].description, 'Brown bread');
  assert.equal(cart[0].product_id, 1);
});

test('every line copies the vat_code from the product', () => {
  const cart = addLine([], BREAD, 1);

  assert.equal(cart[0].vat_code, 'ZER');
});
