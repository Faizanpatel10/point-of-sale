-- Every price change, kept forever.
--
-- Prices move constantly in this shop, and the products table only ever shows
-- today's. Without this, "why is bread R2 more than last week" has no answer,
-- and neither does "who changed it".
--
-- Both prices are stored rather than just the new one: a row that says only
-- what a price became cannot tell you what it was without replaying every
-- earlier row in order.
CREATE TABLE price_history (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  old_price_cents INTEGER NOT NULL,
  new_price_cents INTEGER NOT NULL,
  reason TEXT,
  changed_at TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
);
