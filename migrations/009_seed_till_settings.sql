-- Values the till reads at the moment of a sale. They live here rather than in
-- the code because both can change without the software changing: the card
-- provider may alter what may be passed on, and the owner may decide a
-- different amount needs a manager standing there.
--
-- Stored as whole numbers written as text. The settings column is TEXT, and a
-- rate written "3.0" or "0.03" invites float arithmetic the first time someone
-- needs it as a number. Readers CAST inside SQLite instead.

-- Percent added to a card payment. 3 means 3%.
INSERT INTO settings (key, value) VALUES ('card_surcharge_percent', '3');

-- Adjustments at or above this need a manager PIN. R20.00.
-- A starting figure, not a researched one: the owner should confirm it before
-- the shop opens on the system.
INSERT INTO settings (key, value) VALUES ('adjustment_threshold_cents', '2000');
