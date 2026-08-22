import { shopDayBounds } from './when.js';

const PAYMENT_METHODS = ['CASH', 'CARD', 'EFT', 'CREDIT'];
const ADJUSTMENT_TYPES = ['ROUNDING', 'DISCOUNT', 'GIVEAWAY'];

function totalsBy(db, sql, from, to, keys) {
  const found = Object.fromEntries(keys.map((key) => [key, 0]));
  for (const row of db.prepare(sql).all(from, to)) {
    if (Object.hasOwn(found, row.key)) found[row.key] = row.total;
  }
  return found;
}

export function dailyReport(db, date) {
  const { from, to } = shopDayBounds(date);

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

  const shifts = db
    .prepare(
      `SELECT * FROM shifts WHERE opened_at >= ? AND opened_at < ? ORDER BY id`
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
    date,
    salesTotalCents: sales.total,
    saleCount: sales.n,
    refundsCents,
    payments,
    adjustments,
    topSellers,
    shifts,
  };
}
