import { shopDayBounds, shopDate } from './when.js';
import { marginTenthsPct } from './purchases.js';

const PAYMENT_METHODS = ['CASH', 'CARD', 'EFT', 'CREDIT'];
const ADJUSTMENT_TYPES = ['ROUNDING', 'DISCOUNT', 'GIVEAWAY'];

function totalsBy(db, sql, from, to, keys) {
  const found = Object.fromEntries(keys.map((key) => [key, 0]));
  for (const row of db.prepare(sql).all(from, to)) {
    if (Object.hasOwn(found, row.key)) found[row.key] = row.total;
  }
  return found;
}

function rangeSummary(db, from, to) {
  const sales = db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS total, COUNT(*) AS n
         FROM sales
        WHERE status = 'COMPLETE' AND datetime >= ? AND datetime < ?`
    )
    .get(from, to);

  const payments = totalsBy(
    db,
    `SELECT payments.method AS key, COALESCE(SUM(payments.amount_cents), 0) AS total
       FROM payments
       JOIN sales ON sales.id = payments.sale_id
      WHERE sales.status = 'COMPLETE' AND sales.datetime >= ? AND sales.datetime < ?
      GROUP BY payments.method`,
    from,
    to,
    PAYMENT_METHODS
  );

  const adjustments = totalsBy(
    db,
    `SELECT adjustments.type AS key, COALESCE(SUM(adjustments.amount_cents), 0) AS total
       FROM adjustments
       JOIN sales ON sales.id = adjustments.sale_id
      WHERE sales.status = 'COMPLETE' AND sales.datetime >= ? AND sales.datetime < ?
      GROUP BY adjustments.type`,
    from,
    to,
    ADJUSTMENT_TYPES
  );

  const topSellers = db
    .prepare(
      `SELECT sale_items.description AS description, SUM(sale_items.line_total_cents) AS cents
         FROM sale_items
         JOIN sales ON sales.id = sale_items.sale_id
        WHERE sales.status = 'COMPLETE' AND sales.datetime >= ? AND sales.datetime < ?
        GROUP BY sale_items.description
        ORDER BY cents DESC, sale_items.description
        LIMIT 10`
    )
    .all(from, to);

  const refundsCents = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM refunds
        WHERE datetime >= ? AND datetime < ?`
    )
    .get(from, to).total;

  return {
    salesTotalCents: sales.total,
    saleCount: sales.n,
    refundsCents,
    payments,
    adjustments,
    topSellers,
  };
}

export function dailyReport(db, date) {
  const { from, to } = shopDayBounds(date);
  const summary = rangeSummary(db, from, to);
  const shifts = db
    .prepare('SELECT * FROM shifts WHERE opened_at >= ? AND opened_at < ? ORDER BY id')
    .all(from, to);

  return { date, ...summary, shifts };
}

export function periodReport(db, { fromDate, toDate }) {
  const start = shopDayBounds(fromDate).from;
  const end = shopDayBounds(toDate).to;
  if (fromDate > toDate) throw new Error('Invalid date range');

  const summary = rangeSummary(db, start, end);

  // Gross margin on sold lines whose product has a recorded cost (integer cents only).
  const costedLines = db
    .prepare(
      `SELECT sale_items.sell_by, sale_items.qty, sale_items.line_total_cents, products.cost_cents
         FROM sale_items
         JOIN sales ON sales.id = sale_items.sale_id
         JOIN products ON products.id = sale_items.product_id
        WHERE sales.status = 'COMPLETE'
          AND sales.datetime >= ? AND sales.datetime < ?
          AND products.cost_cents IS NOT NULL AND products.cost_cents > 0`
    )
    .all(start, end);

  let marginRevenueCents = 0;
  let marginCostCents = 0;
  for (const line of costedLines) {
    marginRevenueCents += line.line_total_cents;
    marginCostCents +=
      line.sell_by === 'WEIGHT'
        ? Math.floor((2 * line.cost_cents * line.qty + 1000) / 2000)
        : line.qty * line.cost_cents;
  }
  const grossProfitCents = marginRevenueCents - marginCostCents;
  const grossMarginTenths =
    marginRevenueCents > 0 ? marginTenthsPct(marginCostCents, marginRevenueCents) : null;

  const creditIssuedCents = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM customer_ledger
        WHERE type = 'CHARGE' AND datetime >= ? AND datetime < ?`
    )
    .get(start, end).total;

  const creditCollectedCents = db
    .prepare(
      `SELECT COALESCE(SUM(-amount_cents), 0) AS total
         FROM customer_ledger
        WHERE type = 'PAYMENT' AND datetime >= ? AND datetime < ?`
    )
    .get(start, end).total;

  const supplierSpendCents = db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS total
         FROM purchases
        WHERE date >= ? AND date <= ?`
    )
    .get(fromDate, toDate).total;

  // Daily trend grouped by Johannesburg shop date.
  const trendMap = new Map();
  for (const row of db
    .prepare(
      `SELECT datetime, total_cents FROM sales
        WHERE status = 'COMPLETE' AND datetime >= ? AND datetime < ?
        ORDER BY datetime`
    )
    .all(start, end)) {
    const day = shopDate(row.datetime);
    const current = trendMap.get(day) ?? { date: day, totalCents: 0, saleCount: 0 };
    current.totalCents += row.total_cents;
    current.saleCount += 1;
    trendMap.set(day, current);
  }
  const dailyTrend = [...trendMap.values()];

  // Slow-moving stock: active items with stock on hand, fewest sold in period first.
  const slowMovers = db
    .prepare(
      `SELECT products.id, products.name, products.sell_by,
              COALESCE(SUM(stock_movements.qty_change), 0) AS stock_level,
              -COALESCE(SUM(CASE WHEN stock_movements.type = 'SALE'
                                  AND stock_movements.datetime >= ?
                                  AND stock_movements.datetime < ?
                                 THEN stock_movements.qty_change END), 0) AS sold_qty
         FROM products
         LEFT JOIN stock_movements ON stock_movements.product_id = products.id
        WHERE products.active = 1
        GROUP BY products.id
       HAVING stock_level > 0
        ORDER BY sold_qty ASC, stock_level DESC, products.name
        LIMIT 15`
    )
    .all(start, end);

  return {
    fromDate,
    toDate,
    ...summary,
    marginRevenueCents,
    marginCostCents,
    grossProfitCents,
    grossMarginTenths,
    creditIssuedCents,
    creditCollectedCents,
    supplierSpendCents,
    dailyTrend,
    slowMovers,
  };
}

export function priceHistoryReport(db, { limit = 100 } = {}) {
  return db
    .prepare(
      `SELECT price_history.id, price_history.old_price_cents, price_history.new_price_cents,
              price_history.reason, price_history.changed_at,
              products.name AS product_name,
              users.name AS changed_by
         FROM price_history
         JOIN products ON products.id = price_history.product_id
         LEFT JOIN users ON users.id = price_history.user_id
        ORDER BY price_history.id DESC
        LIMIT ?`
    )
    .all(limit);
}
