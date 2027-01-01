import { recordAudit } from './audit.js';
import { Refusal } from './refusal.js';
import { t } from './strings.js';

export function currentOpenShift(db) {
  return db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL').get() ?? null;
}

// The cashed-up shift a moment fell inside, or null if it was in the shift
// that is still open (or before shifts were kept). A cash-up is a signed-off
// count, so what happened inside one is changed only by a new entry made
// today, never by rewriting it.
export function closedShiftAt(db, datetime) {
  return (
    db
      .prepare('SELECT * FROM shifts WHERE closed_at IS NOT NULL AND opened_at <= ? AND closed_at >= ?')
      .get(datetime, datetime) ?? null
  );
}

export function expectedCash(db, { from, to, openingFloatCents }) {
  const cashTaken = db
    .prepare(
      `SELECT COALESCE(SUM(payments.amount_cents), 0) AS total
         FROM payments
         JOIN sales ON sales.id = payments.sale_id
        WHERE payments.method = 'CASH'
          AND sales.status = 'COMPLETE'
          AND sales.datetime >= ?
          AND sales.datetime <= ?`
    )
    .get(from, to).total;

  const cashRefunded = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM refunds
        WHERE method = 'CASH'
          AND datetime >= ?
          AND datetime <= ?`
    )
    .get(from, to).total;

  const cashDropped = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM cash_drops
        WHERE datetime >= ?
          AND datetime <= ?`
    )
    .get(from, to).total;

  // Money handed over against an account goes in the drawer like any other
  // cash. Left out, it could be pocketed and the count would still balance.
  // Stored negative in the ledger, so the sum is turned around.
  const accountsPaid = -db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM customer_ledger
        WHERE type = 'PAYMENT'
          AND datetime >= ?
          AND datetime <= ?`
    )
    .get(from, to).total;

  return openingFloatCents + cashTaken + accountsPaid - cashRefunded - cashDropped;
}

export function expectedCard(db, { from, to }) {
  const cardTaken = db
    .prepare(
      `SELECT COALESCE(SUM(payments.amount_cents), 0) AS total
         FROM payments
         JOIN sales ON sales.id = payments.sale_id
        WHERE payments.method = 'CARD'
          AND sales.status = 'COMPLETE'
          AND sales.datetime >= ?
          AND sales.datetime <= ?`
    )
    .get(from, to).total;

  const cardRefunded = db
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM refunds
        WHERE method = 'CARD'
          AND datetime >= ?
          AND datetime <= ?`
    )
    .get(from, to).total;

  return cardTaken - cardRefunded;
}

// One row per person who did anything between from and to. A discount and a
// price change belong to the cashier who rang the sale; a void belongs to the
// manager who allowed it; a return to whoever took it back.
export function whoDidWhat(db, { from, to }) {
  return db
    .prepare(
      `SELECT name, sales, voids, returns, return_cents, discounts, discount_cents,
              round_downs, round_down_cents, price_changes, lines_removed, sales_cleared
         FROM (
           SELECT users.name,
             (SELECT COUNT(*) FROM sales
               WHERE sales.user_id = users.id AND status = 'COMPLETE'
                 AND datetime >= $from AND datetime <= $to) AS sales,
             (SELECT COUNT(*) FROM sales
               WHERE voided_by = users.id AND voided_at >= $from AND voided_at <= $to) AS voids,
             -- One return paid back two ways is two rows written at one moment.
             (SELECT COUNT(DISTINCT sale_id || '@' || datetime) FROM refunds
               WHERE refunds.user_id = users.id AND datetime >= $from AND datetime <= $to) AS returns,
             (SELECT COALESCE(SUM(amount_cents), 0) FROM refunds
               WHERE refunds.user_id = users.id AND datetime >= $from AND datetime <= $to) AS return_cents,
             (SELECT COUNT(*) FROM adjustments JOIN sales ON sales.id = adjustments.sale_id
               WHERE sales.user_id = users.id AND adjustments.type IN ('DISCOUNT', 'GIVEAWAY')
                 AND sales.datetime >= $from AND sales.datetime <= $to) AS discounts,
             (SELECT COALESCE(SUM(adjustments.amount_cents), 0) FROM adjustments JOIN sales ON sales.id = adjustments.sale_id
               WHERE sales.user_id = users.id AND adjustments.type IN ('DISCOUNT', 'GIVEAWAY')
                 AND sales.datetime >= $from AND sales.datetime <= $to) AS discount_cents,
             -- A round-down chosen at the till carries no reason; cash rounded
             -- to 5c always does, and nobody chose that.
             (SELECT COUNT(*) FROM adjustments JOIN sales ON sales.id = adjustments.sale_id
               WHERE sales.user_id = users.id AND adjustments.type = 'ROUNDING' AND adjustments.reason IS NULL
                 AND sales.datetime >= $from AND sales.datetime <= $to) AS round_downs,
             (SELECT COALESCE(SUM(adjustments.amount_cents), 0) FROM adjustments JOIN sales ON sales.id = adjustments.sale_id
               WHERE sales.user_id = users.id AND adjustments.type = 'ROUNDING' AND adjustments.reason IS NULL
                 AND sales.datetime >= $from AND sales.datetime <= $to) AS round_down_cents,
             (SELECT COUNT(*) FROM sale_items JOIN sales ON sales.id = sale_items.sale_id
               WHERE sales.user_id = users.id AND sale_items.price_overridden = 1
                 AND sales.datetime >= $from AND sales.datetime <= $to) AS price_changes,
             (SELECT COUNT(*) FROM audit_log
               WHERE audit_log.user_id = users.id AND action = 'LINE_REMOVED'
                 AND datetime >= $from AND datetime <= $to) AS lines_removed,
             (SELECT COUNT(*) FROM audit_log
               WHERE audit_log.user_id = users.id AND action = 'SALE_CLEARED'
                 AND datetime >= $from AND datetime <= $to) AS sales_cleared
           FROM users
         )
        WHERE sales + voids + returns + discounts + round_downs + price_changes + lines_removed + sales_cleared > 0
        ORDER BY name`
    )
    .all({ from, to });
}

export function recordCashDrop(db, { userId, witnessId, amountCents, now = new Date() }) {
  const open = currentOpenShift(db);
  if (!open) throw new Error('A shift is not open');
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A cash amount must be a whole number of cents');
  }
  if (witnessId === userId) throw new Error('The witness must be somebody else');

  const datetime = now.toISOString();
  db.transaction(() => {
    const id = db
      .prepare(
        `INSERT INTO cash_drops (shift_id, datetime, user_id, witness_id, amount_cents)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(open.id, datetime, userId, witnessId, amountCents).lastInsertRowid;

    recordAudit(db, {
      userId,
      action: 'CASH_DROP',
      entity: 'shift',
      entityId: open.id,
      before: null,
      after: {
        drop_id: Number(id),
        amount_cents: amountCents,
        witness_id: witnessId,
        witness_name: db.prepare('SELECT name FROM users WHERE id = ?').get(witnessId).name,
      },
      now: datetime,
    });
  })();
}

function requireCents(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Refusal('INVALID', t('shift.cashWhole'));
  }
}

export function openShift(db, { userId, openingFloatCents, now = new Date() }) {
  requireCents(openingFloatCents);

  if (currentOpenShift(db)) {
    throw new Refusal('INVALID', t('shift.alreadyOpen'));
  }

  return db
    .prepare(
      `INSERT INTO shifts (user_id, opened_at, opening_float_cents)
       VALUES (?, ?, ?)`
    )
    .run(userId, now.toISOString(), openingFloatCents).lastInsertRowid;
}

export function closeShift(db, { countedCashCents, countedCardCents, userId, now = new Date() }) {
  requireCents(countedCashCents);
  requireCents(countedCardCents);

  const open = currentOpenShift(db);
  if (!open) {
    throw new Refusal('INVALID', t('shift.notOpen'));
  }

  const closedAt = now.toISOString();
  const expected = expectedCash(db, {
    from: open.opened_at,
    to: closedAt,
    openingFloatCents: open.opening_float_cents,
  });
  const variance = countedCashCents - expected;
  const expectedCardCents = expectedCard(db, { from: open.opened_at, to: closedAt });
  const cardVariance = countedCardCents - expectedCardCents;

  db.transaction(() => {
    db.prepare(
      `UPDATE shifts
          SET closed_at = ?, counted_cash_cents = ?, expected_cash_cents = ?, variance_cents = ?,
              counted_card_cents = ?, expected_card_cents = ?, card_variance_cents = ?
        WHERE id = ? AND closed_at IS NULL`
    ).run(closedAt, countedCashCents, expected, variance, countedCardCents, expectedCardCents, cardVariance, open.id);

    recordAudit(db, {
      userId: userId ?? open.user_id,
      action: 'CASH_UP',
      entity: 'shift',
      entityId: open.id,
      before: { expected_cash_cents: expected, opening_float_cents: open.opening_float_cents },
      after: {
        counted_cash_cents: countedCashCents,
        expected_cash_cents: expected,
        variance_cents: variance,
        counted_card_cents: countedCardCents,
        expected_card_cents: expectedCardCents,
        card_variance_cents: cardVariance,
      },
      now: closedAt,
    });
  })();

  return db.prepare('SELECT * FROM shifts WHERE id = ?').get(open.id);
}
