import { randomBytes } from 'node:crypto';

const sessions = new Map();

export function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { userId });
  return token;
}

export function getSession(token) {
  return sessions.get(token) ?? null;
}

const SID = /(?:^|;\s*)sid=([0-9a-f]+)/;

export function tokenFromRequest(request) {
  return SID.exec(request.headers.cookie ?? '')?.[1] ?? null;
}

// Signing out forgets the token here, not only in the browser. A cookie copied
// off the till PC before the shift ended has to stop working too.
export function destroySession(token) {
  if (token === null) return;

  sessions.delete(token);
}

// The signed-in user with their role, or null. Screens that turn people away
// need the role, not just the id.
export function userFromRequest(db, request) {
  const token = tokenFromRequest(request);
  const userId = token === null ? null : (getSession(token)?.userId ?? null);
  if (userId === null) return null;

  return db.prepare('SELECT id, name, role FROM users WHERE id = ? AND active = 1').get(userId) ?? null;
}
