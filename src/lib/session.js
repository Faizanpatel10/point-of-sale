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

// The signed-in user with their role, or null. Screens that turn people away
// need the role, not just the id.
export function userFromRequest(db, request) {
  const match = /(?:^|;\s*)sid=([0-9a-f]+)/.exec(request.headers.cookie ?? '');
  const userId = match ? (getSession(match[1])?.userId ?? null) : null;
  if (userId === null) return null;

  return db.prepare('SELECT id, name, role FROM users WHERE id = ? AND active = 1').get(userId) ?? null;
}
