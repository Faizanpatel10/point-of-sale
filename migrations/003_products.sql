CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_gu TEXT,
  name_hi TEXT,
  category_id INTEGER REFERENCES categories(id),
  sell_by TEXT NOT NULL CHECK (sell_by IN ('EACH', 'WEIGHT')),
  vat_code TEXT NOT NULL CHECK (vat_code IN ('STD', 'ZER', 'EXE')),
  cost_cents INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL,
  pack_size INTEGER NOT NULL DEFAULT 1,
  parent_product_id INTEGER REFERENCES products(id),
  units_per_parent INTEGER,
  tile_order INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  CHECK (parent_product_id IS NULL OR units_per_parent IS NOT NULL)
);
