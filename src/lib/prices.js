// Changing a shelf price and recording why are the same act. Keeping them in
// one transaction means the catalogue and the history can never disagree
// about what a product costs or when it changed.

import { recordAudit } from './audit.js';

export function changeProductPrice(db, productId, newPriceCents, userId, reason = null) {
  const product = db.prepare('SELECT name, price_cents FROM products WHERE id = ?').get(productId);
  if (!product) return 0;

  // Saving a price that has not moved records nothing. A row here would make
  // the history noisy exactly where it needs to be readable.
  if (product.price_cents === newPriceCents) return 0;

  return db.transaction(() => {
    const now = new Date();
    db.prepare(
      `INSERT INTO price_history
         (product_id, old_price_cents, new_price_cents, reason, changed_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(productId, product.price_cents, newPriceCents, reason, now.toISOString(), userId);

    recordAudit(db, {
      userId,
      action: 'PRICE',
      entity: 'product',
      entityId: productId,
      before: { price_cents: product.price_cents },
      after: { name: product.name, price_cents: newPriceCents },
      now,
    });

    return db.prepare('UPDATE products SET price_cents = ? WHERE id = ?').run(newPriceCents, productId)
      .changes;
  })();
}

// Newest first: the question is almost always "what did this cost before?"
export function priceHistory(db, productId, limit = 5) {
  return db
    .prepare(
      `SELECT price_history.*, users.name AS changed_by
         FROM price_history
         LEFT JOIN users ON users.id = price_history.user_id
        WHERE product_id = ?
        ORDER BY price_history.id DESC
        LIMIT ?`
    )
    .all(productId, limit);
}
