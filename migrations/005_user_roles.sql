-- SQLite cannot add a CHECK constraint to an existing table, so users is
-- rebuilt: create, copy, drop, rename. The migration runner wraps this file
-- in a transaction, so a power cut leaves the old table intact.
CREATE TABLE users_rebuilt (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('cashier', 'manager', 'owner')),
  language TEXT NOT NULL DEFAULT 'en',
  active INTEGER NOT NULL DEFAULT 1
);

INSERT INTO users_rebuilt (id, name, pin_hash, pin_salt, role, language, active)
SELECT id, name, pin_hash, pin_salt, role, language, active FROM users;

DROP TABLE users;

ALTER TABLE users_rebuilt RENAME TO users;
