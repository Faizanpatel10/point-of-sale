CREATE TABLE product_barcodes (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  barcode TEXT NOT NULL UNIQUE
);
