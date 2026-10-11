-- The level at which a product should be ordered again, in the same unit as
-- its stock: units for EACH, grams for WEIGHT. NULL means nobody has set one,
-- and such a product never appears on the low-stock list.
ALTER TABLE products ADD COLUMN reorder_level INTEGER CHECK (reorder_level IS NULL OR reorder_level >= 0);
