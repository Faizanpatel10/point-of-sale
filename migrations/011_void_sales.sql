-- A sale is never edited or deleted: the original stays readable years later
-- when SARS asks. Correcting a mistake means marking the sale void and saying
-- who allowed it and why, which needs somewhere to record all three.
--
-- The status column already accepts VOID and the receipt already prints a VOID
-- banner; until now nothing could actually set it, so a cashier who rang up
-- the wrong sale had no way to correct it.
ALTER TABLE sales ADD COLUMN void_reason TEXT;
ALTER TABLE sales ADD COLUMN voided_by INTEGER REFERENCES users(id);
ALTER TABLE sales ADD COLUMN voided_at TEXT;
