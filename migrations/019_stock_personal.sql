-- Staff or family taking goods is not a giveaway and not waste. The spec asks
-- for its own type so a month's personal use can be read apart from what was
-- given to a customer or written off as damaged.
--
-- SQLite cannot widen a CHECK constraint in place, so the table is rebuilt:
-- create, copy, drop, rename — the pattern migrations 005, 012 and 017 used.
-- The migration runner wraps this file in a transaction, so a power cut leaves
-- the old table intact.
CREATE TABLE stock_movements_rebuilt (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (
    type IN ('SALE', 'PURCHASE', 'ADJUSTMENT', 'WASTE', 'BREAK_PACK', 'GIVEAWAY', 'PERSONAL')
  ),
  qty_change INTEGER NOT NULL,
  reference TEXT,
  reason TEXT,
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
);

INSERT INTO stock_movements_rebuilt
  (id, product_id, type, qty_change, reference, reason, datetime, user_id)
SELECT
  id, product_id, type, qty_change, reference, reason, datetime, user_id
FROM stock_movements;

DROP TABLE stock_movements;

ALTER TABLE stock_movements_rebuilt RENAME TO stock_movements;
