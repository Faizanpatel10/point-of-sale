-- A return is not a void. The original sale still happened: SARS, the day's
-- takings, and the receipt stay as they were. These rows are what came back
-- later — stock in, money out today — so yesterday cannot be rewritten.
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('CASH', 'CREDIT'))
);

CREATE TABLE refund_items (
  id INTEGER PRIMARY KEY,
  refund_id INTEGER NOT NULL REFERENCES refunds(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  qty INTEGER NOT NULL,
  line_total_cents INTEGER NOT NULL
);
