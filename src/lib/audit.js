export function recordAudit(db, { userId, action, entity, entityId = null, before = null, after = null, now = new Date() }) {
  const when = typeof now === 'string' ? now : now.toISOString();
  db.prepare(
    `INSERT INTO audit_log (datetime, user_id, action, entity, entity_id, before, after)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    when,
    userId,
    action,
    entity,
    entityId,
    before == null ? null : JSON.stringify(before),
    after == null ? null : JSON.stringify(after)
  );
}

export function listAudit(db, limit = 200) {
  return db
    .prepare(
      `SELECT audit_log.*, users.name AS user_name
         FROM audit_log
         LEFT JOIN users ON users.id = audit_log.user_id
        ORDER BY audit_log.id DESC
        LIMIT ?`
    )
    .all(limit)
    .map(readEntry);
}

// One unreadable row must not hide the rest of the log, so it keeps its raw
// before and after text and is marked damaged.
function readEntry(row) {
  try {
    return {
      ...row,
      before: row.before == null ? null : JSON.parse(row.before),
      after: row.after == null ? null : JSON.parse(row.after),
    };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { ...row, damaged: true };
  }
}
