-- Money is whole cents and quantities are whole units or grams. INTEGER
-- columns still accept 17.5 or 'R17.50' as they are, so the database refuses
-- them here instead of trusting every code path to have checked first.

CREATE TRIGGER products_whole_insert BEFORE INSERT ON products
WHEN typeof(NEW.price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.cost_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.units_per_parent) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'products: money and quantities must be whole numbers'); END;

CREATE TRIGGER products_whole_update BEFORE UPDATE OF price_cents, cost_cents, units_per_parent ON products
WHEN typeof(NEW.price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.cost_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.units_per_parent) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'products: money and quantities must be whole numbers'); END;

CREATE TRIGGER sales_whole_insert BEFORE INSERT ON sales
WHEN typeof(NEW.total_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'sales: money must be whole cents'); END;

CREATE TRIGGER sales_whole_update BEFORE UPDATE OF total_cents ON sales
WHEN typeof(NEW.total_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'sales: money must be whole cents'); END;

CREATE TRIGGER sale_items_whole_insert BEFORE INSERT ON sale_items
WHEN typeof(NEW.qty) NOT IN ('integer', 'null')
  OR typeof(NEW.unit_price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.line_total_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.original_unit_price_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'sale_items: money and quantities must be whole numbers'); END;

CREATE TRIGGER sale_items_whole_update BEFORE UPDATE OF qty, unit_price_cents, line_total_cents, original_unit_price_cents ON sale_items
WHEN typeof(NEW.qty) NOT IN ('integer', 'null')
  OR typeof(NEW.unit_price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.line_total_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.original_unit_price_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'sale_items: money and quantities must be whole numbers'); END;

CREATE TRIGGER payments_whole_insert BEFORE INSERT ON payments
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'payments: money must be whole cents'); END;

CREATE TRIGGER payments_whole_update BEFORE UPDATE OF amount_cents ON payments
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'payments: money must be whole cents'); END;

CREATE TRIGGER adjustments_whole_insert BEFORE INSERT ON adjustments
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'adjustments: money must be whole cents'); END;

CREATE TRIGGER adjustments_whole_update BEFORE UPDATE OF amount_cents ON adjustments
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'adjustments: money must be whole cents'); END;

CREATE TRIGGER stock_movements_whole_insert BEFORE INSERT ON stock_movements
WHEN typeof(NEW.qty_change) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'stock_movements: quantities must be whole numbers'); END;

CREATE TRIGGER stock_movements_whole_update BEFORE UPDATE OF qty_change ON stock_movements
WHEN typeof(NEW.qty_change) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'stock_movements: quantities must be whole numbers'); END;

CREATE TRIGGER price_history_whole_insert BEFORE INSERT ON price_history
WHEN typeof(NEW.old_price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.new_price_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'price_history: money must be whole cents'); END;

CREATE TRIGGER price_history_whole_update BEFORE UPDATE OF old_price_cents, new_price_cents ON price_history
WHEN typeof(NEW.old_price_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.new_price_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'price_history: money must be whole cents'); END;

CREATE TRIGGER customers_whole_insert BEFORE INSERT ON customers
WHEN typeof(NEW.credit_limit_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'customers: money must be whole cents'); END;

CREATE TRIGGER customers_whole_update BEFORE UPDATE OF credit_limit_cents ON customers
WHEN typeof(NEW.credit_limit_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'customers: money must be whole cents'); END;

CREATE TRIGGER customer_ledger_whole_insert BEFORE INSERT ON customer_ledger
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.balance_after_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'customer_ledger: money must be whole cents'); END;

CREATE TRIGGER customer_ledger_whole_update BEFORE UPDATE OF amount_cents, balance_after_cents ON customer_ledger
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.balance_after_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'customer_ledger: money must be whole cents'); END;

CREATE TRIGGER shifts_whole_insert BEFORE INSERT ON shifts
WHEN typeof(NEW.opening_float_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.counted_cash_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.expected_cash_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.variance_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.counted_card_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.expected_card_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.card_variance_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'shifts: money must be whole cents'); END;

CREATE TRIGGER shifts_whole_update BEFORE UPDATE OF opening_float_cents, counted_cash_cents, expected_cash_cents, variance_cents, counted_card_cents, expected_card_cents, card_variance_cents ON shifts
WHEN typeof(NEW.opening_float_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.counted_cash_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.expected_cash_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.variance_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.counted_card_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.expected_card_cents) NOT IN ('integer', 'null')
  OR typeof(NEW.card_variance_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'shifts: money must be whole cents'); END;

CREATE TRIGGER refunds_whole_insert BEFORE INSERT ON refunds
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'refunds: money must be whole cents'); END;

CREATE TRIGGER refunds_whole_update BEFORE UPDATE OF amount_cents ON refunds
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'refunds: money must be whole cents'); END;

CREATE TRIGGER refund_items_whole_insert BEFORE INSERT ON refund_items
WHEN typeof(NEW.qty) NOT IN ('integer', 'null')
  OR typeof(NEW.line_total_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'refund_items: money and quantities must be whole numbers'); END;

CREATE TRIGGER refund_items_whole_update BEFORE UPDATE OF qty, line_total_cents ON refund_items
WHEN typeof(NEW.qty) NOT IN ('integer', 'null')
  OR typeof(NEW.line_total_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'refund_items: money and quantities must be whole numbers'); END;

CREATE TRIGGER cash_drops_whole_insert BEFORE INSERT ON cash_drops
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'cash_drops: money must be whole cents'); END;

CREATE TRIGGER cash_drops_whole_update BEFORE UPDATE OF amount_cents ON cash_drops
WHEN typeof(NEW.amount_cents) NOT IN ('integer', 'null')
BEGIN SELECT RAISE(ABORT, 'cash_drops: money must be whole cents'); END;
