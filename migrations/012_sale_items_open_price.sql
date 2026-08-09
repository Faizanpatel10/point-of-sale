-- Most sales in this shop are weighed goods priced at the counter and rung up
-- as a rand amount. That line is real money sold, but there is no catalogue
-- row behind it, so product_id has to be allowed to be absent.
--
-- SQLite cannot relax NOT NULL in place, so sale_items is rebuilt: create,
-- copy, drop, rename — the same pattern migration 005 used for users. The
-- migration runner wraps this file in a transaction, so a power cut leaves the
-- old table intact.
--
-- Nullable is not unchecked: the foreign key stays, so a line naming a product
-- that does not exist is still refused. Only "no product at all" is new.
CREATE TABLE sale_items_rebuilt (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER REFERENCES products(id),
  description TEXT NOT NULL,
  sell_by TEXT NOT NULL CHECK (sell_by IN ('EACH', 'WEIGHT')),
  qty INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  vat_code TEXT NOT NULL CHECK (vat_code IN ('STD', 'ZER', 'EXE')),
  line_total_cents INTEGER NOT NULL
);

INSERT INTO sale_items_rebuilt
  (id, sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents)
SELECT
  id, sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code, line_total_cents
FROM sale_items;

DROP TABLE sale_items;

ALTER TABLE sale_items_rebuilt RENAME TO sale_items;
