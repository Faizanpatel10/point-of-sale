-- Stock level is never a column. It is the sum of this table.
--
-- A number you can edit answers "how many do I have" but never "why does the
-- system think I have 12 loaves?". Every change to stock is a row here, with a
-- reason and the person responsible, so the second question always has an
-- answer. Selling is what first moves stock, which is why the table arrives in
-- the till phase rather than with the catalogue.
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (
    type IN ('SALE', 'PURCHASE', 'ADJUSTMENT', 'WASTE', 'BREAK_PACK', 'GIVEAWAY')
  ),
  -- Negative for stock going out, positive for stock coming in. Units for an
  -- EACH product, grams for a WEIGHT one, matching sale_items.qty.
  qty_change INTEGER NOT NULL,
  -- What caused it, e.g. the sale number. Free text because the causes live in
  -- different tables and some, like a stock count, have no row at all.
  reference TEXT,
  reason TEXT,
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
);
