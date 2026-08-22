-- A single list of the things that move money or the rules around it, so the
-- owner can see who changed a price, voided a sale, took a discount, moved a
-- credit limit, or cashed up, without hunting through five other tables.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  before TEXT,
  after TEXT
);
