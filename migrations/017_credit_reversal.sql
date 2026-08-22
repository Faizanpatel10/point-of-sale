-- Goods that came back over the counter were never bought, so a voided credit
-- sale has to come off the customer's page. Until now it did not: the stock
-- returned and the debt stayed, so the book asked for money the shop was not
-- owed.
--
-- The charge is never edited or deleted. A row is added that takes it back, the
-- same way a void adds a reversing stock movement rather than removing the
-- original one, so the page still shows what was taken and when.
--
-- A reversal is not a payment. The customer handed over nothing, and a
-- statement that called it a payment would be a lie the shop could not defend
-- if the account were ever argued about. It gets its own type.
--
-- SQLite cannot widen a CHECK constraint in place, so customer_ledger is
-- rebuilt: create, copy, drop, rename — the pattern migrations 005 and 012
-- used. The migration runner wraps this file in a transaction, so a power cut
-- leaves the old table intact.
CREATE TABLE customer_ledger_rebuilt (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('CHARGE', 'PAYMENT', 'REVERSAL')),
  amount_cents INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  sale_id INTEGER REFERENCES sales(id),
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id)
);

INSERT INTO customer_ledger_rebuilt
  (id, customer_id, type, amount_cents, balance_after_cents, sale_id, datetime, user_id)
SELECT
  id, customer_id, type, amount_cents, balance_after_cents, sale_id, datetime, user_id
FROM customer_ledger;

DROP TABLE customer_ledger;

ALTER TABLE customer_ledger_rebuilt RENAME TO customer_ledger;

-- Dropping the old table took its index with it.
CREATE INDEX idx_customer_ledger_customer ON customer_ledger(customer_id, id);
