import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLine, changeQty, removeLine, cartTotal, cartItemCount } from '../src/lib/cart.js';
import { weightLineTotal } from '../src/lib/weight.js';

// Plain objects, not database rows: the cart never touches SQLite.
const BREAD = {
  id: 1,
  name: 'Brown bread',
  sell_by: 'EACH',
  vat_code: 'ZER',
  price_cents: 1750,
};

// price_cents is per kilogram for a weighed product, and qty is in grams.
const TOMATOES = {
  id: 2,
  name: 'Tomatoes',
  sell_by: 'WEIGHT',
  vat_code: 'ZER',
  price_cents: 3875,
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

test('scanning the same EACH product twice increments the quantity', () => {
  // Two tins of the same beans are one line saying 2, not two lines saying 1.
  // A cashier checking the screen against the counter counts lines.
  const cart = addLine(addLine([], BREAD, 1), BREAD, 1);

  assert.equal(cart.length, 1);
  assert.equal(cart[0].qty, 2);
  assert.equal(cart[0].line_total_cents, 3500, 'and the total follows the quantity');
});

test('adding the same WEIGHT product twice makes a separate line', () => {
  // Two weighings are two different things: 400g of tomatoes and another 250g
  // are not 650g of anything the customer chose.
  const cart = addLine(addLine([], TOMATOES, 400), TOMATOES, 250);

  assert.equal(cart.length, 2);
  assert.deepEqual(
    cart.map((line) => line.qty),
    [400, 250]
  );
});

test('a WEIGHT line totals through weightLineTotal', () => {
  const cart = addLine([], TOMATOES, 1350);

  // 3875c per kg over 1.35kg. Asserted against the shared helper rather than a
  // number typed here, so the two can never round apart.
  assert.equal(cart[0].line_total_cents, weightLineTotal(3875, 1350));
  assert.equal(cart[0].line_total_cents, 5231);
});

test('changeQty recalculates the line total', () => {
  const cart = changeQty(addLine([], BREAD, 1), 0, 3);

  assert.equal(cart[0].qty, 3);
  assert.equal(cart[0].line_total_cents, 5250);
});

test('changeQty recalculates a WEIGHT line through weightLineTotal', () => {
  // Re-weighing after the customer takes one tomato back off the scale.
  const cart = changeQty(addLine([], TOMATOES, 1350), 0, 900);

  assert.equal(cart[0].qty, 900);
  assert.equal(cart[0].line_total_cents, weightLineTotal(3875, 900));
});

test('changeQty to 0 removes the line', () => {
  // The cashier zeroing a quantity means "I should not have added this", and
  // an empty line left on screen would be rung up as nothing at a price.
  const cart = changeQty(addLine([], BREAD, 2), 0, 0);

  assert.deepEqual(cart, []);
});

test('changeQty leaves the other lines alone', () => {
  const cart = changeQty(addLine(addLine([], BREAD, 1), TOMATOES, 500), 0, 4);

  assert.equal(cart.length, 2);
  assert.equal(cart[0].qty, 4);
  assert.equal(cart[1].qty, 500, 'the untouched line is unchanged');
});

test('removeLine removes that line', () => {
  const cart = removeLine(addLine(addLine([], BREAD, 1), TOMATOES, 500), 0);

  assert.equal(cart.length, 1);
  assert.equal(cart[0].description, 'Tomatoes', 'the right line was removed');
});

test('cartTotal sums the line totals', () => {
  const cart = addLine(addLine([], BREAD, 2), TOMATOES, 1350);

  assert.equal(cartTotal(cart), 3500 + 5231);
});

test('cartTotal of an empty cart is 0', () => {
  // The opening state of every sale. Null or undefined here would spread into
  // the payment screen the moment the till is switched on.
  assert.equal(cartTotal([]), 0);
});

test('cartItemCount counts EACH quantity and each WEIGHT line as one', () => {
  // Two loaves are two items. 400g of tomatoes is one bag, not 400 items.
  const cart = addLine(addLine([], BREAD, 2), TOMATOES, 400);

  assert.equal(cartItemCount(cart), 3);
  assert.equal(cartItemCount([]), 0);
});

test('cartTotal follows a removed line', () => {
  const cart = addLine(addLine([], BREAD, 2), TOMATOES, 1350);

  assert.equal(cartTotal(removeLine(cart, 1)), 3500);
});

test('changeQty and removeLine leave the original cart untouched', () => {
  const before = addLine([], BREAD, 2);

  changeQty(before, 0, 9);
  removeLine(before, 0);

  assert.equal(before.length, 1, 'still one line');
  assert.equal(before[0].qty, 2, 'still the original quantity');
});

const ITEM = { id: null, name: 'Item', sell_by: 'EACH', vat_code: 'ZER', price_cents: 4500 };

test('an open-price line carries no product', () => {
  const cart = addLine([], ITEM, 1);

  assert.equal(cart[0].product_id, null);
  assert.equal(cart[0].description, 'Item');
  assert.equal(cart[0].line_total_cents, 4500);
});

test('two open-price lines stay separate', () => {
  // Both have no product, so matching on product_id would merge R45 of
  // tomatoes with R20 of potatoes into two-at-R45.
  const cart = addLine(addLine([], ITEM, 1), { ...ITEM, price_cents: 2000 }, 1);

  assert.equal(cart.length, 2);
  assert.deepEqual(cart.map((line) => line.line_total_cents), [4500, 2000]);
});
