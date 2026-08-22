-- A credit account is more than a name. The shop needs a way to find the
-- person (phone, address) and a cap on what they may owe, or the book is
-- just a list of numbers again.
ALTER TABLE customers ADD COLUMN address TEXT;
ALTER TABLE customers ADD COLUMN credit_limit_cents INTEGER;
