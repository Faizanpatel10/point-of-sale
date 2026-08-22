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
  if (text === '') throw new Error('A reason is required.');
  return text;
}

function positiveQty(qty) {
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new Error('Quantity must be a whole number greater than zero.');
  }
  return qty;
}

function wholeQty(qty) {
  if (!Number.isInteger(qty) || qty < 0) {
    throw new Error('Quantity must be a whole number.');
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
