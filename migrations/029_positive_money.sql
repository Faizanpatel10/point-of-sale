-- A payment of nothing or less is money going the wrong way through a sale,
-- and once one was written the cash-up expected less than was handed over.
-- Only rounding may be negative: cash rounded up collects a cent or two more.

CREATE TRIGGER payments_positive_insert BEFORE INSERT ON payments
WHEN NEW.amount_cents <= 0
BEGIN SELECT RAISE(ABORT, 'payments: an amount must be more than nothing'); END;

CREATE TRIGGER payments_positive_update BEFORE UPDATE OF amount_cents ON payments
WHEN NEW.amount_cents <= 0
BEGIN SELECT RAISE(ABORT, 'payments: an amount must be more than nothing'); END;

CREATE TRIGGER adjustments_positive_insert BEFORE INSERT ON adjustments
WHEN NEW.type != 'ROUNDING' AND NEW.amount_cents <= 0
BEGIN SELECT RAISE(ABORT, 'adjustments: a discount or giveaway must be more than nothing'); END;

CREATE TRIGGER adjustments_positive_update BEFORE UPDATE OF amount_cents ON adjustments
WHEN NEW.type != 'ROUNDING' AND NEW.amount_cents <= 0
BEGIN SELECT RAISE(ABORT, 'adjustments: a discount or giveaway must be more than nothing'); END;
