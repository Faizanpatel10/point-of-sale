import { lineTotalFor } from './cart.js';
import { recordReversal } from './credit.js';
import { Refusal } from './refusal.js';

function requiredReason(reason) {
  const text = String(reason ?? '').trim();
  if (text === '') throw new Refusal('INVALID', 'A reason is required.');
  return text;
}

function alreadyReturnedQty(db, saleId) {
  const rows = db
    .prepare(
      `SELECT refund_items.sale_item_id AS id, COALESCE(SUM(refund_items.qty), 0) AS qty
         FROM refund_items
         JOIN refunds ON refunds.id = refund_items.refund_id
        WHERE refunds.sale_id = ?
        GROUP BY refund_items.sale_item_id`
    )
    .all(saleId);
  return Object.fromEntries(rows.map((row) => [row.id, row.qty]));
}

function halfUpShare(part, whole, total) {
  if (whole === 0) return 0;
  return Math.floor((2 * part * total + whole) / (2 * whole));
}

export function returnedQty(db, saleItemId) {
  return (
    db
      .prepare(
        `SELECT COALESCE(SUM(qty), 0) AS qty FROM refund_items WHERE sale_item_id = ?`
      )
      .get(saleItemId).qty
  );
}

export function returnSale(db, { saleId, items, reason, userId, refundMethod, now = new Date() }) {
  const why = requiredReason(reason);
  const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
  if (!sale) throw new Error('Not found');
  if (sale.status === 'VOID') {
    throw new Refusal('INVALID', 'A voided sale cannot be returned.');
  }

  return db.transaction(() => {
    const lines = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    const already = alreadyReturnedQty(db, saleId);
    const requested = [];

    for (const item of items ?? []) {
      if (!Number.isInteger(item.qty) || item.qty < 0) {
        throw new Refusal('INVALID', 'Quantity must be a whole number.');
      }
      if (item.qty === 0) continue;

      const line = lines.find((row) => String(row.id) === String(item.saleItemId));
      if (!line) throw new Refusal('INVALID', 'That line is not on this sale.');

      const done = already[line.id] ?? 0;
      if (done + item.qty > line.qty) {
        throw new Refusal('INVALID', 'Cannot return more than was sold.');
      }

      requested.push({
        line,
        qty: item.qty,
        cents: lineTotalFor(line.sell_by, line.unit_price_cents, item.qty),
      });
    }

    if (requested.length === 0) {
      throw new Refusal('INVALID', 'Nothing to return.');
    }

    const paid = db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payments WHERE sale_id = ?')
      .get(saleId).n;
    const alreadyRefunded = db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM refunds WHERE sale_id = ?')
      .get(saleId).n;

    const leftover = lines.every((line) => {
      const extra = requested.find((row) => row.line.id === line.id)?.qty ?? 0;
      return line.qty - (already[line.id] ?? 0) - extra === 0;
    });

    const amountCents = leftover
      ? paid - alreadyRefunded
      : halfUpShare(
          requested.reduce((sum, row) => sum + row.cents, 0),
          sale.total_cents,
          paid
        );

    const payments = db
      .prepare('SELECT method, customer_id FROM payments WHERE sale_id = ?')
      .all(saleId);
    const creditOnly = payments.length === 1 && payments[0].method === 'CREDIT';
    const paidByCard = payments.some((payment) => payment.method === 'CARD');
    // Card money can go back on the machine or out of the drawer, and only the
    // person at the counter knows which. Guessing puts the cash-up out.
    if (!creditOnly && paidByCard && refundMethod !== 'CASH' && refundMethod !== 'CARD') {
      throw new Refusal('INVALID', 'Choose whether the money goes back as cash or on the card.');
    }
    if (refundMethod === 'CARD' && !paidByCard) {
      throw new Refusal('INVALID', 'Nothing on this sale was paid by card.');
    }
    const method = creditOnly ? 'CREDIT' : paidByCard ? refundMethod : 'CASH';
    const when = now.toISOString();

    const refundId = db
      .prepare(
        `INSERT INTO refunds (sale_id, datetime, user_id, reason, amount_cents, method)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(saleId, when, userId, why, amountCents, method).lastInsertRowid;

    const addItem = db.prepare(
      `INSERT INTO refund_items (refund_id, sale_item_id, qty, line_total_cents)
       VALUES (?, ?, ?, ?)`
    );
    const addMovement = db.prepare(
      `INSERT INTO stock_movements (product_id, type, qty_change, reference, reason, datetime, user_id)
       VALUES (?, 'ADJUSTMENT', ?, ?, ?, ?, ?)`
    );

    for (const row of requested) {
      addItem.run(refundId, row.line.id, row.qty, row.cents);
      if (row.line.product_id != null) {
        addMovement.run(
          row.line.product_id,
          row.qty,
          sale.sale_number,
          `Return of sale ${sale.sale_number}: ${why}`,
          when,
          userId
        );
      }
    }

    if (method === 'CREDIT' && amountCents > 0 && payments[0].customer_id != null) {
      recordReversal(db, {
        customerId: payments[0].customer_id,
        amountCents,
        saleId,
        userId,
      });
    }

    return { id: refundId, amount_cents: amountCents, method };
  })();
}
