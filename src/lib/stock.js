import { Refusal } from './refusal.js';

// The level is in units for an EACH product and grams for a WEIGHT one,
// matching how qty_change was recorded.
//
// COALESCE because SUM over no rows is NULL in SQL. A product nobody has moved
// yet has none on record, and returning null here would poison the arithmetic
// and the display that use it.
//
// The result can be negative, and is left that way deliberately: selling stock
// that was never captured is how a real shop drifts, and clamping at zero would
// hide the fact that the books disagree with the shelf.
export function stockLevel(db, productId) {
  return db
    .prepare(
      'SELECT COALESCE(SUM(qty_change), 0) AS level FROM stock_movements WHERE product_id = ?'
    )
    .get(productId).level;
}

function requiredReason(reason) {
  const text = String(reason ?? '').trim();
  if (text === '') throw new Refusal('INVALID', 'A reason is required.');
  return text;
}

function positiveQty(qty) {
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new Refusal('INVALID', 'Quantity must be a whole number greater than zero.');
  }
  return qty;
}

function wholeQty(qty) {
  if (!Number.isSafeInteger(qty) || qty < 0) {
    throw new Refusal('INVALID', 'Quantity must be a whole number.');
  }
  return qty;
}

function addMovement(db, { productId, type, qtyChange, reason, userId, now = new Date() }) {
  return db
    .prepare(
      `INSERT INTO stock_movements
         (product_id, type, qty_change, reference, reason, datetime, user_id)
       VALUES (?, ?, ?, NULL, ?, ?, ?)`
    )
    .run(productId, type, qtyChange, reason ?? null, now.toISOString(), userId).lastInsertRowid;
}

export function receiveStock(db, { productId, qty, reason, userId, now }) {
  return addMovement(db, {
    productId,
    type: 'PURCHASE',
    qtyChange: positiveQty(qty),
    reason: String(reason ?? '').trim() || null,
    userId,
    now,
  });
}

export function writeOffWaste(db, { productId, qty, reason, userId, now }) {
  return addMovement(db, {
    productId,
    type: 'WASTE',
    qtyChange: -positiveQty(qty),
    reason: requiredReason(reason),
    userId,
    now,
  });
}

export function takeForPersonal(db, { productId, qty, reason, userId, now }) {
  return addMovement(db, {
    productId,
    type: 'PERSONAL',
    qtyChange: -positiveQty(qty),
    reason: requiredReason(reason),
    userId,
    now,
  });
}

export function countStock(db, { productId, counted, reason, userId, now }) {
  const level = stockLevel(db, productId);
  return addMovement(db, {
    productId,
    type: 'ADJUSTMENT',
    qtyChange: wholeQty(counted) - level,
    reason: requiredReason(reason),
    userId,
    now,
  });
}

export function listStock(db, search = '') {
  return db
    .prepare(
      `SELECT products.id, products.name, products.sell_by,
              COALESCE(SUM(stock_movements.qty_change), 0) AS level
         FROM products
         LEFT JOIN stock_movements ON stock_movements.product_id = products.id
        WHERE products.active = 1 AND products.name LIKE ?
        GROUP BY products.id
        ORDER BY products.name`
    )
    .all(`%${search}%`);
}

export function setReorderLevel(db, { productId, level }) {
  if (level !== null && (!Number.isSafeInteger(level) || level < 0)) {
    throw new Refusal('INVALID', 'A reorder level must be a whole number.');
  }
  db.prepare('UPDATE products SET reorder_level = ? WHERE id = ?').run(level, productId);
}

const RECENT_DAYS = 28;

// What to order, fastest seller first: running out of bread costs more than
// running out of candles. "Recently" is four weeks, so a month-end rush and a
// quiet week both count.
export function lowStock(db, now = new Date()) {
  const since = new Date(now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT products.id, products.name, products.sell_by, products.reorder_level,
              COALESCE(SUM(stock_movements.qty_change), 0) AS level,
              -COALESCE(SUM(CASE WHEN stock_movements.type = 'SALE' AND stock_movements.datetime >= ?
                                 THEN stock_movements.qty_change END), 0) AS sold_recently
         FROM products
         LEFT JOIN stock_movements ON stock_movements.product_id = products.id
        WHERE products.active = 1 AND products.reorder_level IS NOT NULL
        GROUP BY products.id
       HAVING level <= products.reorder_level
        ORDER BY sold_recently DESC, products.name`
    )
    .all(since);
}

export function listMovements(db, productId) {
  return db
    .prepare(
      `SELECT stock_movements.*, users.name AS user_name
         FROM stock_movements
         JOIN users ON users.id = stock_movements.user_id
        WHERE product_id = ?
        ORDER BY stock_movements.id DESC`
    )
    .all(productId);
}

// Units as a whole number, or kilograms to the gram for a weighed product.
// Integer arithmetic only: grams are the stored unit.
export function formatStockQty(sellBy, qty) {
  if (sellBy !== 'WEIGHT') return String(qty);
  const sign = qty < 0 ? '-' : '';
  const absolute = Math.abs(qty);
  const kilograms = Math.floor(absolute / 1000);
  const grams = absolute % 1000;
  return `${sign}${kilograms}.${String(grams).padStart(3, '0')} kg`;
}
