import { weightLineTotal } from './weight.js';
import { sumCents } from './money.js';

// The cart is a plain array of lines. No database, no HTTP, no dates — just
// arithmetic, so the part of the till that handles money can be tested without
// standing anything up.
//
// Every function returns a new cart rather than editing the one it was given.
// A half-applied change to a live cart during a sale is not a state worth being
// able to reach.

// EACH: price is per unit and qty counts units.
// WEIGHT: price is per kilogram and qty is grams, so the rounding rule in
// weight.js decides the cent rather than a multiplication here.
//
// Takes plain values rather than an object because both a product
// (price_cents) and a cart line (unit_price_cents) need this, and an object
// parameter would silently read undefined off whichever shape it was not
// written for.
function lineTotal(sellBy, unitPriceCents, qty) {
  return sellBy === 'WEIGHT' ? weightLineTotal(unitPriceCents, qty) : unitPriceCents * qty;
}

// The same rule, for callers that need to price a line that does not exist —
// asking what a line would have come to at a different price.
export { lineTotal as lineTotalFor };

// Each line copies what it needs from the product instead of pointing at it.
// The same reason sale_items does: correcting a product's name or price later
// must not rewrite what a past sale recorded.
function buildLine(product, qty) {
  return {
    product_id: product.id,
    description: product.name,
    sell_by: product.sell_by,
    qty,
    unit_price_cents: product.price_cents,
    vat_code: product.vat_code,
    line_total_cents: lineTotal(product.sell_by, product.price_cents, qty),
  };
}

export function addLine(cart, product, qty) {
  // Only EACH lines merge. Two tins of the same beans are one line saying 2,
  // because a cashier checking the screen against the counter counts lines.
  //
  // Weighed goods never merge: 400g of tomatoes and a further 250g are two
  // weighings, not 650g of anything the customer chose, and collapsing them
  // would lose the amounts that were actually put on the scale.
  //
  // An open-price line has no product at all, and two of those never merge:
  // matching on a null id would fold R45 of tomatoes and R20 of potatoes into
  // two-at-R45.
  if (product.sell_by !== 'WEIGHT' && product.id != null) {
    // A repriced line keeps its own price. Merging into it would sell the next
    // one at the cut price too, without anyone choosing that.
    const index = cart.findIndex((line) => line.product_id === product.id && !line.price_overridden);

    if (index !== -1) {
      const combined = cart[index].qty + qty;
      return cart.map((line, position) =>
        position === index
          ? {
              ...line,
              qty: combined,
              line_total_cents: lineTotal(product.sell_by, product.price_cents, combined),
            }
          : line
      );
    }
  }

  return [...cart, buildLine(product, qty)];
}

// A line already carries everything the total needs, so changing a quantity
// never has to go back to the product — which means a price change mid-sale
// cannot silently reprice what is already in the cart.
export function changeQty(cart, lineIndex, qty) {
  // Zero means "I should not have added this". Leaving a line at nothing would
  // be rung up as an item at no price.
  if (qty === 0) return removeLine(cart, lineIndex);

  return cart.map((line, position) =>
    position === lineIndex
      ? { ...line, qty, line_total_cents: lineTotal(line.sell_by, line.unit_price_cents, qty) }
      : line
  );
}

// Sell this line at a different price, for this sale only. The catalogue is
// not touched: stock marked down at the counter, a damaged tin, a haggled
// price — none of those change the shelf price tomorrow.
//
// The original is captured the first time and then left alone, so a cashier
// correcting their own correction still leaves the catalogue price on record
// rather than their first guess.
export function changePrice(cart, lineIndex, unitPriceCents) {
  return cart.map((line, position) =>
    position === lineIndex
      ? {
          ...line,
          unit_price_cents: unitPriceCents,
          original_unit_price_cents: line.original_unit_price_cents ?? line.unit_price_cents,
          price_overridden: 1,
          line_total_cents: lineTotal(line.sell_by, unitPriceCents, line.qty),
        }
      : line
  );
}

export function removeLine(cart, lineIndex) {
  return cart.filter((line, position) => position !== lineIndex);
}

// What the customer owes, in cents. Through sumCents so that every total in
// the system adds money the same way.
export function cartTotal(cart) {
  return sumCents(cart.map((line) => line.line_total_cents));
}

// How many things the customer is taking. EACH quantity counts as that many;
// a WEIGHT line is one bag, not 400 grams of items.
export function cartItemCount(cart) {
  return cart.reduce((n, line) => n + (line.sell_by === 'WEIGHT' ? 1 : line.qty), 0);
}
