// The cart is a plain array of lines. No database, no HTTP, no dates — just
// arithmetic, so the part of the till that handles money can be tested without
// standing anything up.
//
// Every function returns a new cart rather than editing the one it was given.
// A half-applied change to a live cart during a sale is not a state worth being
// able to reach.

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
    line_total_cents: product.price_cents * qty,
  };
}

export function addLine(cart, product, qty) {
  return [...cart, buildLine(product, qty)];
}
