// The level is in units for an EACH product and grams for a WEIGHT one,
// matching how qty_change was recorded.
//
// COALESCE because SUM over no rows is NULL in SQL. A product nobody has moved
// yet has none on record, and returning null here would poison the arithmetic
// and the display that use it.
//
// The result can be negative, and is left that way deliberately: selling stock
// that was never captured is how a real shop drifts, and clamping at zero would
// hide the fact that the books disagree with the shelf.
export function stockLevel(db, productId) {
  return db
    .prepare(
      'SELECT COALESCE(SUM(qty_change), 0) AS level FROM stock_movements WHERE product_id = ?'
    )
    .get(productId).level;
}
