export function listHeld(db) {
  return db
    .prepare('SELECT id, payload FROM held_sales ORDER BY id')
    .all()
    .map((row) => ({ id: row.id, ...JSON.parse(row.payload) }));
}

export function holdSale(db, { cart, payments, adjustments, tenderedCents, userId, now = new Date() }) {
  return db
    .prepare('INSERT INTO held_sales (held_at, user_id, payload) VALUES (?, ?, ?)')
    .run(
      now.toISOString(),
      userId,
      JSON.stringify({ cart, payments, adjustments, tenderedCents })
    ).lastInsertRowid;
}

export function takeHeld(db, index) {
  const held = listHeld(db)[index];
  if (!held) return null;

  db.prepare('DELETE FROM held_sales WHERE id = ?').run(held.id);
  return held;
}
