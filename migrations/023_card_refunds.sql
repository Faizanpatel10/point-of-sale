-- A card sale brought back was being recorded as cash out of the drawer, even
-- when the money went back on the card machine. The cash-up then expected
-- less cash than was really there. A refund can now say CARD.
--
-- SQLite cannot widen a CHECK constraint in place, so refunds is rebuilt:
-- create, copy, drop, rename, as migrations 012 and 017 did. refund_items is
-- rebuilt with it because it points at refunds, and with foreign keys on
-- SQLite refuses to drop a table that rows still point at. The new
-- refund_items points at refunds_rebuilt, and the rename carries that over to
-- refunds. The migration runner wraps this file in a transaction, so a power
-- cut leaves the old tables intact.
CREATE TABLE refunds_rebuilt (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('CASH', 'CREDIT', 'CARD'))
);

INSERT INTO refunds_rebuilt (id, sale_id, datetime, user_id, reason, amount_cents, method)
SELECT id, sale_id, datetime, user_id, reason, amount_cents, method
FROM refunds;

CREATE TABLE refund_items_rebuilt (
  id INTEGER PRIMARY KEY,
  refund_id INTEGER NOT NULL REFERENCES refunds_rebuilt(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  qty INTEGER NOT NULL,
  line_total_cents INTEGER NOT NULL
);

INSERT INTO refund_items_rebuilt (id, refund_id, sale_item_id, qty, line_total_cents)
SELECT id, refund_id, sale_item_id, qty, line_total_cents
FROM refund_items;

DROP TABLE refund_items;
DROP TABLE refunds;

ALTER TABLE refunds_rebuilt RENAME TO refunds;
ALTER TABLE refund_items_rebuilt RENAME TO refund_items;
