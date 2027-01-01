import { lineTotalFor } from './cart.js';
import { recordReversal } from './credit.js';
import { recordAudit } from './audit.js';
import { closedShiftAt } from './shifts.js';
import { Refusal } from './refusal.js';
import { t } from './strings.js';

function requiredReason(reason) {
  const text = String(reason ?? '').trim();
  if (text === '') throw new Refusal('INVALID', t('returns.reasonNeeded'));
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
    throw new Refusal('INVALID', t('returns.voided'));
  }

  return db.transaction(() => {
    const lines = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    const already = alreadyReturnedQty(db, saleId);
    const requested = [];

    for (const item of items ?? []) {
      if (!Number.isInteger(item.qty) || item.qty < 0) {
        throw new Refusal('INVALID', t('returns.qtyWhole'));
      }
      if (item.qty === 0) continue;

      const line = lines.find((row) => String(row.id) === String(item.saleItemId));
      if (!line) throw new Refusal('INVALID', t('returns.lineMissing'));

      const done = already[line.id] ?? 0;
      if (done + item.qty > line.qty) {
        throw new Refusal('INVALID', t('returns.moreThanSold'));
      }

      requested.push({
        line,
        qty: item.qty,
        cents: lineTotalFor(line.sell_by, line.unit_price_cents, item.qty),
      });
    }

    if (requested.length === 0) {
      throw new Refusal('INVALID', t('returns.nothing'));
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
      .prepare('SELECT method, customer_id, amount_cents FROM payments WHERE sale_id = ?')
      .all(saleId);
    const creditOnly = payments.length === 1 && payments[0].method === 'CREDIT';
    const paidByCard = payments.some((payment) => payment.method === 'CARD');
    // Card money can go back on the machine or out of the drawer, and only the
    // person at the counter knows which. Guessing puts the cash-up out.
    if (!creditOnly && paidByCard && refundMethod !== 'CASH' && refundMethod !== 'CARD') {
      throw new Refusal('INVALID', t('returns.refundMethod'));
    }
    if (refundMethod === 'CARD' && !paidByCard) {
      throw new Refusal('INVALID', t('returns.noCard'));
    }
    const method = creditOnly ? 'CREDIT' : paidByCard ? refundMethod : 'CASH';
    const when = now.toISOString();

    // The part put on an account comes off that account. Paying it out of the
    // drawer would hand over cash that was never taken, and leave the debt.
    const creditShares = [];
    for (const customerId of new Set(payments.filter((p) => p.method === 'CREDIT' && p.customer_id != null).map((p) => p.customer_id))) {
      const charged = payments
        .filter((p) => p.method === 'CREDIT' && p.customer_id === customerId)
        .reduce((sum, p) => sum + p.amount_cents, 0);
      const reversed = -db
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) AS n FROM customer_ledger
            WHERE sale_id = ? AND customer_id = ? AND type = 'REVERSAL'`
        )
        .get(saleId, customerId).n;
      const share = leftover ? charged - reversed : Math.min(halfUpShare(amountCents, paid, charged), charged - reversed);
      if (share > 0) creditShares.push({ customerId, cents: share });
    }
    const creditCents = creditShares.reduce((sum, row) => sum + row.cents, 0);
    const otherCents = amountCents - creditCents;
    if (method === 'CARD') {
      const cardPaid = payments
        .filter((payment) => payment.method === 'CARD')
        .reduce((sum, payment) => sum + payment.amount_cents, 0);
      const cardRefunded = db
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) AS n
             FROM refunds
            WHERE sale_id = ? AND method = 'CARD'`
        )
        .get(saleId).n;
      if (otherCents > cardPaid - cardRefunded) {
        throw new Refusal('INVALID', t('returns.cardLimit'));
      }
    }

    const addRefund = db.prepare(
      `INSERT INTO refunds (sale_id, datetime, user_id, reason, amount_cents, method)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const refundIds = [];
    if (otherCents > 0 || creditCents === 0) {
      refundIds.push(addRefund.run(saleId, when, userId, why, otherCents, method).lastInsertRowid);
    }
    if (creditCents > 0) {
      refundIds.push(addRefund.run(saleId, when, userId, why, creditCents, 'CREDIT').lastInsertRowid);
    }
    const refundId = refundIds[0];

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

    for (const share of creditShares) {
      recordReversal(db, { customerId: share.customerId, amountCents: share.cents, saleId, userId });
    }

    // The refund belongs to today's shift, the sale to one already cashed up.
    // This line is the link between them, so a difference between the two
    // counts can be traced without anyone's closed count being rewritten.
    const closedShift = closedShiftAt(db, sale.datetime);
    if (closedShift) {
      recordAudit(db, {
        userId,
        action: 'RETURN_CLOSED_SHIFT',
        entity: 'sale',
        entityId: sale.id,
        after: { sale_number: sale.sale_number, shift_id: closedShift.id, amount_cents: amountCents, reason: why },
        now: when,
      });
    }

    return { id: refundId, amount_cents: amountCents, method: otherCents > 0 ? method : 'CREDIT' };
  })();
}
