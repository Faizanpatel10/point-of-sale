import { NOBODY, hashPin, verifyPin } from './pin.js';
import { recordAudit } from './audit.js';
import { isLocked, recordFailure, clearFailures } from './login-throttle.js';
import { t, normalizeLanguage } from './strings.js';
import { Refusal } from './refusal.js';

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

// The manager PIN guards voids, returns, discounts and credit past the limit,
// so it gets the same five-tries lock as sign-in, counted per manager name.
const managerKey = (name) => `manager|${typedName(name).toLowerCase()}`;

export function managerLocked(name) {
  return isLocked(managerKey(name));
}

// What to tell the person at the till when the manager check said no. While
// the lock holds, even the right PIN is refused, and saying "wrong PIN" then
// would send the manager round in circles.
export function managerRefusal(name, usual) {
  return managerLocked(name) ? t('pin.managerLocked') : usual;
}

// Someone with the authority has to stand at the till and enter their own PIN.
// Only a manager or owner qualifies, so a cashier cannot authorise their own
// correction by typing their own name into the manager box.
export function verifyManager(db, name, pin) {
  const trimmed = typedName(name);
  if (trimmed === '') return null;
  if (managerLocked(trimmed)) return null;

  const manager = db
    .prepare(
      `SELECT id, pin_hash, pin_salt FROM users
        WHERE name = ? COLLATE NOCASE AND active = 1 AND role IN ('manager', 'owner')`
    )
    .get(trimmed);

  // An unknown name is checked against a throwaway hash, so it is refused in
  // the same time as a real manager with a wrong PIN.
  const pinMatches = verifyPin(String(pin ?? ''), manager?.pin_hash ?? NOBODY.hash, manager?.pin_salt ?? NOBODY.salt);
  if (!manager || !pinMatches) {
    recordFailure(managerKey(trimmed));
    // Someone guessing a manager's PIN at the till shows up on the audit log
    // under that manager, so they can see it was not them. Never the PIN.
    if (manager) {
      recordAudit(db, { userId: manager.id, action: 'MANAGER_PIN_WRONG', entity: 'user', entityId: manager.id, after: { name: trimmed } });
    }
    return null;
  }

  clearFailures(managerKey(trimmed));
  return manager.id;
}

// The PIN is hashed here and never held anywhere else. hashPin makes a fresh
// salt per user, so two people who happen to choose the same PIN do not have
// matching rows — otherwise the database itself would leak who shares a PIN.
export function createUser(db, { name, pin, role, language = 'en' }) {
  // Sign-in finds a person by name, so two Siphos would be one login.
  const taken = db.prepare('SELECT 1 FROM users WHERE name = ? COLLATE NOCASE').get(typedName(name));
  if (taken) throw new Refusal('NAME_TAKEN', 'That name is already in use.');

  const { hash, salt } = hashPin(pin);

  return db
    .prepare('INSERT INTO users (name, pin_hash, pin_salt, role, language) VALUES (?, ?, ?, ?, ?)')
    .run(typedName(name), hash, salt, role, normalizeLanguage(language)).lastInsertRowid;
}

export function listUsers(db) {
  return db.prepare('SELECT id, name, role, language, active FROM users ORDER BY active DESC, name').all();
}

export function setUserLanguage(db, { userId, language }) {
  userRow(db, userId);
  db.prepare('UPDATE users SET language = ? WHERE id = ?').run(normalizeLanguage(language), userId);
}

const userRow = (db, userId) => {
  const row = db.prepare('SELECT id, name, role, active FROM users WHERE id = ?').get(userId);
  if (!row) throw new Error('Not found');
  return row;
};

// Nobody else can add users or reset PINs, so losing the last owner would lock
// the shop out of its own system.
const otherActiveOwners = (db, userId) =>
  db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND id != ?").get(userId).n;

export function setUserRole(db, { userId, role, byUserId }) {
  const before = userRow(db, userId);
  if (before.role === 'owner' && role !== 'owner' && otherActiveOwners(db, userId) === 0) {
    throw new Refusal('LAST_OWNER', 'The shop needs at least one owner.');
  }

  db.transaction(() => {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
    recordAudit(db, {
      userId: byUserId,
      action: 'USER_ROLE',
      entity: 'user',
      entityId: userId,
      before: { name: before.name, role: before.role },
      after: { name: before.name, role },
    });
  })();
}

export function setUserPin(db, { userId, pin, byUserId }) {
  const before = userRow(db, userId);
  const { hash, salt } = hashPin(pin);

  db.transaction(() => {
    db.prepare('UPDATE users SET pin_hash = ?, pin_salt = ? WHERE id = ?').run(hash, salt, userId);
    recordAudit(db, {
      userId: byUserId,
      action: 'USER_PIN',
      entity: 'user',
      entityId: userId,
      after: { name: before.name },
    });
  })();
}

export function setUserActive(db, { userId, active, byUserId }) {
  const before = userRow(db, userId);
  if (!active && before.role === 'owner' && otherActiveOwners(db, userId) === 0) {
    throw new Refusal('LAST_OWNER', 'The shop needs at least one owner.');
  }

  db.transaction(() => {
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, userId);
    recordAudit(db, {
      userId: byUserId,
      action: active ? 'USER_RESTORE' : 'USER_RETIRE',
      entity: 'user',
      entityId: userId,
      after: { name: before.name, role: before.role },
    });
  })();
}
