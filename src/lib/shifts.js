import { recordAudit } from './audit.js';

export function currentOpenShift(db) {
  return db.prepare('SELECT * FROM shifts WHERE closed_at IS NULL').get() ?? null;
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

  return openingFloatCents + cashTaken - cashRefunded;
}

function requireCents(value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error('A cash amount must be a whole number of cents');
  }
}

export function openShift(db, { userId, openingFloatCents, now = new Date() }) {
  requireCents(openingFloatCents);

  if (currentOpenShift(db)) {
    throw new Error('A shift is already open');
  }

  return db
    .prepare(
      `INSERT INTO shifts (user_id, opened_at, opening_float_cents)
       VALUES (?, ?, ?)`
    )
    .run(userId, now.toISOString(), openingFloatCents).lastInsertRowid;
}

export function closeShift(db, { countedCashCents, userId, now = new Date() }) {
  requireCents(countedCashCents);

  const open = currentOpenShift(db);
  if (!open) {
    throw new Error('A shift is not open');
  }

  const closedAt = now.toISOString();
  const expected = expectedCash(db, {
    from: open.opened_at,
    to: closedAt,
    openingFloatCents: open.opening_float_cents,
  });
  const variance = countedCashCents - expected;

  db.transaction(() => {
    db.prepare(
      `UPDATE shifts
          SET closed_at = ?, counted_cash_cents = ?, expected_cash_cents = ?, variance_cents = ?
        WHERE id = ? AND closed_at IS NULL`
    ).run(closedAt, countedCashCents, expected, variance, open.id);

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
      },
      now: closedAt,
    });
  })();

  return db.prepare('SELECT * FROM shifts WHERE id = ?').get(open.id);
}
