-- A sale is the permanent record of money changing hands. Nothing here is ever
-- edited after the fact: a mistake is corrected by a VOID and a new sale, so
-- the original stays readable years later when SARS asks.

CREATE TABLE sales (
  id INTEGER PRIMARY KEY,
  -- Human-readable and sequential, so a customer and the shopkeeper can talk
  -- about the same sale. UNIQUE because it is the number on the receipt.
  sale_number TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  datetime TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETE', 'VOID'))
);

-- Every line copies what it needs from the product rather than pointing at it.
-- Prices change, names get corrected and products get deactivated; a receipt
-- reprinted next year must still show what was actually sold and charged.
CREATE TABLE sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  description TEXT NOT NULL,
  sell_by TEXT NOT NULL CHECK (sell_by IN ('EACH', 'WEIGHT')),
  -- Units for EACH, grams for WEIGHT. Always an integer.
  qty INTEGER NOT NULL,
  -- Cents per unit for EACH, cents per kilogram for WEIGHT.
  unit_price_cents INTEGER NOT NULL,
  -- Captured, never calculated here. VAT figures cannot be reconstructed once
  -- a product's code has been corrected.
  vat_code TEXT NOT NULL CHECK (vat_code IN ('STD', 'ZER', 'EXE')),
  line_total_cents INTEGER NOT NULL
);

-- Split payments are normal, not an edge case: part cash, part card is an
-- ordinary afternoon. One row per method used.
CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  -- CREDIT is listed although Phase 3 builds it. Adding it later would mean
  -- rebuilding the table; including it now costs one word.
  method TEXT NOT NULL CHECK (method IN ('CASH', 'CARD', 'EFT', 'CREDIT')),
  amount_cents INTEGER NOT NULL,
  surcharge_cents INTEGER NOT NULL DEFAULT 0
);

-- Rounding, discounts and giveaways look identical in the cash drawer at the
-- end of the day and are completely different things. Keeping them apart, each
-- with a reason and the person who authorised it, is the most valuable control
-- in the system.
CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  type TEXT NOT NULL CHECK (type IN ('ROUNDING', 'DISCOUNT', 'GIVEAWAY')),
  amount_cents INTEGER NOT NULL,
  reason TEXT,
  authorised_by INTEGER NOT NULL REFERENCES users(id)
);
