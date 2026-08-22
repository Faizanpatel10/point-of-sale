-- A held sale is a customer waiting, not money owed. It still has to survive
-- the till being restarted: a power cut mid-queue must not dump the person
-- who was asked to stand aside. The live cart stays in memory on purpose —
-- an abandoned scan is not a debt.
CREATE TABLE held_sales (
  id INTEGER PRIMARY KEY,
  held_at TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  payload TEXT NOT NULL
);
