-- One drawer, one open shift. The float is what was in it when the day
-- started; counted is what is in it when they cash up; expected is the float
-- plus every cash payment on a sale that was still complete at close.
-- Variance is counted minus expected: a shortage is negative, and is recorded
-- without being judged.
CREATE TABLE shifts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL,
  opening_float_cents INTEGER NOT NULL,
  closed_at TEXT,
  counted_cash_cents INTEGER,
  expected_cash_cents INTEGER,
  variance_cents INTEGER
);

-- At most one unclosed shift: the shop has one till and one drawer.
CREATE UNIQUE INDEX idx_shifts_one_open ON shifts((closed_at IS NULL)) WHERE closed_at IS NULL;
