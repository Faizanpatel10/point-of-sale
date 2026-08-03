import { weightLineTotal } from './weight.js';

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
function lineTotal(product, qty) {
  return product.sell_by === 'WEIGHT'
    ? weightLineTotal(product.price_cents, qty)
    : product.price_cents * qty;
}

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
    line_total_cents: lineTotal(product, qty),
  };
}

export function addLine(cart, product, qty) {
  // Only EACH lines merge. Two tins of the same beans are one line saying 2,
  // because a cashier checking the screen against the counter counts lines.
  //
  // Weighed goods never merge: 400g of tomatoes and a further 250g are two
  // weighings, not 650g of anything the customer chose, and collapsing them
  // would lose the amounts that were actually put on the scale.
  if (product.sell_by !== 'WEIGHT') {
    const index = cart.findIndex((line) => line.product_id === product.id);

    if (index !== -1) {
      const combined = cart[index].qty + qty;
      return cart.map((line, position) =>
        position === index
          ? { ...line, qty: combined, line_total_cents: lineTotal(product, combined) }
          : line
      );
    }
  }

  return [...cart, buildLine(product, qty)];
}
