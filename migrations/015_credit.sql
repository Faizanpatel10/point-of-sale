-- The credit book. This is how the shop trades: goods now, money at the end of
-- the week or the month, written in a paper book that can be lost, rained on,
-- or argued with.
--
-- Names are unique and case-insensitive, because that is how a book works —
-- "John" written twice is one page, not two. Two genuinely different Johns get
-- told apart the same way they always were, by adding something: "John B".
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  created_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

-- Every entry on a customer's page, kept forever.
--
-- amount_cents is signed: a charge is positive because it increases what is
-- owed, a payment is negative because it reduces it. The balance is then the
-- sum of the column and cannot disagree with itself — the same reason stock is
-- the sum of its movements rather than a number somebody edits.
--
-- balance_after_cents is what the balance was at that moment, so a statement
-- reads like the paper page did. It is a record, not the source of truth: the
-- sum is.
CREATE TABLE customer_ledger (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('CHARGE', 'PAYMENT')),
  amount_cents INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  sale_id INTEGER REFERENCES sales(id),
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
);

CREATE INDEX idx_customer_ledger_customer ON customer_ledger(customer_id, id);

-- Which customer a credit payment was written to. Null for cash, card and EFT,
-- which belong to nobody in particular.
ALTER TABLE payments ADD COLUMN customer_id INTEGER REFERENCES customers(id);
