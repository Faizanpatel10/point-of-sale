import { hashPin } from './pin.js';

// The PIN is hashed here and never held anywhere else. hashPin makes a fresh
// salt per user, so two people who happen to choose the same PIN do not have
// matching rows — otherwise the database itself would leak who shares a PIN.
export function createUser(db, { name, pin, role }) {
  const { hash, salt } = hashPin(pin);

  return db
    .prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)')
    .run(name, hash, salt, role).lastInsertRowid;
}
