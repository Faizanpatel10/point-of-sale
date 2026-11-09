// A held sale whose payload cannot be read is still a customer's goods, so it
// stays in the table and is listed as damaged with its raw text.
function readHeld(row) {
  try {
    return { id: row.id, ...JSON.parse(row.payload) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { id: row.id, damaged: true, payload: row.payload };
  }
}

export function listHeld(db) {
  return db
    .prepare('SELECT id, payload FROM held_sales ORDER BY id')
    .all()
    .map(readHeld);
}

export function holdSale(db, { cart, payments, adjustments, tenderedCents, invoice = null, userId, now = new Date() }) {
  return db
    .prepare('INSERT INTO held_sales (held_at, user_id, payload) VALUES (?, ?, ?)')
    .run(
      now.toISOString(),
      userId,
      JSON.stringify({ cart, payments, adjustments, tenderedCents, invoice })
    ).lastInsertRowid;
}

export function findHeld(db, id) {
  const row = db.prepare('SELECT id, payload FROM held_sales WHERE id = ?').get(id);
  return row ? readHeld(row) : null;
}

export function takeHeld(db, id) {
  const held = findHeld(db, id);
  if (!held) return null;

  db.prepare('DELETE FROM held_sales WHERE id = ?').run(held.id);
  return held;
}
