-- A cashier can sell a line at a price other than the catalogue's: stock
-- marked down at the counter, a damaged tin, a haggled price. The catalogue is
-- not touched — that price is for this sale only.
--
-- Both columns exist so the owner's reports can tell a deliberate override
-- from an ordinary sale, and say what the price would have been. Without the
-- original, an override is indistinguishable from a price change nobody
-- recorded.
--
-- The customer's receipt shows only what they paid. These are for the shop.
ALTER TABLE sale_items ADD COLUMN original_unit_price_cents INTEGER;
ALTER TABLE sale_items ADD COLUMN price_overridden INTEGER NOT NULL DEFAULT 0;
