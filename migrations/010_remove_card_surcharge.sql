-- Card surcharging is prohibited in South Africa: PASA rules, the Visa and
-- Mastercard scheme rules, and s23 of the Consumer Protection Act. The shop
-- does not do it, so the system must have nowhere to put one.
--
-- Migration 009 seeded the rate before this was established. Forward-only
-- migrations mean it is removed here rather than edited there.
DELETE FROM settings WHERE key = 'card_surcharge_percent';

-- The payments table had 0 rows when this was written. DROP COLUMN is safe
-- regardless: it keeps every other column's data.
ALTER TABLE payments DROP COLUMN surcharge_cents;
