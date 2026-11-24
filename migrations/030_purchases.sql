-- Phase 4: supplier invoices and purchase line items.
-- Every money and quantity column enforces whole integers at the database layer.
CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact TEXT,
  address TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE TABLE purchases (
  id INTEGER PRIMARY KEY,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  invoice_number TEXT NOT NULL,
  date TEXT NOT NULL,
  total_cents INTEGER NOT NULL CHECK (typeof(total_cents) = 'integer' AND total_cents > 0),
  captured_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE purchase_items (
  id INTEGER PRIMARY KEY,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty_packs INTEGER NOT NULL CHECK (typeof(qty_packs) = 'integer' AND qty_packs > 0),
  pack_size INTEGER NOT NULL CHECK (typeof(pack_size) = 'integer' AND pack_size > 0),
  cost_per_pack_cents INTEGER NOT NULL CHECK (typeof(cost_per_pack_cents) = 'integer' AND cost_per_pack_cents > 0),
  unit_cost_cents INTEGER NOT NULL CHECK (typeof(unit_cost_cents) = 'integer' AND unit_cost_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK (typeof(line_total_cents) = 'integer' AND line_total_cents > 0)
);

CREATE INDEX idx_purchases_date ON purchases(date);
CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
CREATE INDEX idx_purchase_items_product ON purchase_items(product_id);
