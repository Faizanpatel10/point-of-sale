import { hashPin, verifyPin } from './pin.js';

// A name typed at a till is not a secret — the PIN is. So the name is matched
// the way customer names already are: trimmed, and capitals ignored. Being
// strict about it protected nothing and refused the one person allowed to act,
// with a message that never said the case was wrong.
const typedName = (name) => String(name ?? '').trim();

export function findUserByName(db, name) {
  const trimmed = typedName(name);
  if (trimmed === '') return null;

  return (
    db
      .prepare('SELECT id, pin_hash, pin_salt FROM users WHERE name = ? COLLATE NOCASE AND active = 1')
      .get(trimmed) ?? null
  );
}

// Someone with the authority has to stand at the till and enter their own PIN.
// Only a manager or owner qualifies, so a cashier cannot authorise their own
// correction by typing their own name into the manager box.
export function verifyManager(db, name, pin) {
  const trimmed = typedName(name);
  if (trimmed === '') return null;

  const manager = db
    .prepare(
      `SELECT id, pin_hash, pin_salt FROM users
        WHERE name = ? COLLATE NOCASE AND active = 1 AND role IN ('manager', 'owner')`
    )
    .get(trimmed);

  if (!manager || !verifyPin(String(pin ?? ''), manager.pin_hash, manager.pin_salt)) return null;

  return manager.id;
}

// The PIN is hashed here and never held anywhere else. hashPin makes a fresh
// salt per user, so two people who happen to choose the same PIN do not have
// matching rows — otherwise the database itself would leak who shares a PIN.
export function createUser(db, { name, pin, role }) {
  const { hash, salt } = hashPin(pin);

  return db
    .prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)')
    .run(name, hash, salt, role).lastInsertRowid;
}
