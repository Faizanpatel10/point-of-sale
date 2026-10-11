-- During a busy day notes are taken out of the drawer and put in the safe, so
-- the drawer never holds more than the shop can afford to lose. Each drop is
-- counted by one person and watched by a manager or owner, and the cash-up
-- then expects that much less in the drawer.
CREATE TABLE cash_drops (
  id INTEGER PRIMARY KEY,
  shift_id INTEGER NOT NULL REFERENCES shifts(id),
  datetime TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  witness_id INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  CHECK (witness_id <> user_id)
);
