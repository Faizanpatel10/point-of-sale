-- The card machine prints its own total for the day. Typing it in at cash-up
-- and comparing it with the card sales the till recorded catches a card sale
-- rung up as cash, or one pressed as Card that never went through the machine.
-- Shifts closed before this have no card count, so the columns allow NULL.
ALTER TABLE shifts ADD COLUMN counted_card_cents INTEGER;
ALTER TABLE shifts ADD COLUMN expected_card_cents INTEGER;
ALTER TABLE shifts ADD COLUMN card_variance_cents INTEGER;
