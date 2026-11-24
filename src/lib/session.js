import { randomBytes } from 'node:crypto';

const sessions = new Map();
const lastUsed = new Map();

// A till left signed in while the cashier steps out lets anyone sell, void or
// open the credit book under their name. After this long untouched, the next
// tap goes to sign-in. The cart is the till's, not the session's, so it waits.
export const IDLE_LOCK_MS = 60 * 60 * 1000;

export function createSession(userId, now = Date.now()) {
  // Sessions nobody came back to would otherwise sit in memory until restart.
  for (const [token, used] of lastUsed) {
    if (now - used > IDLE_LOCK_MS) destroySession(token);
  }

  const token = randomBytes(32).toString('hex');
  sessions.set(token, { userId });
  lastUsed.set(token, now);
  return token;
}

export const sessionCount = () => sessions.size;

export function getSession(token, now = Date.now()) {
  const session = sessions.get(token);
  if (!session) return null;

  if (now - lastUsed.get(token) > IDLE_LOCK_MS) {
    destroySession(token);
    return null;
  }
  lastUsed.set(token, Math.max(now, lastUsed.get(token)));
  return session;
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
  lastUsed.delete(token);
}

// A new PIN means the old one may have leaked, so whoever signed in with it
// is signed out. The session making the change can be kept.
export function destroySessionsFor(userId, { except = null } = {}) {
  for (const [token, session] of sessions) {
    if (session.userId === userId && token !== except) destroySession(token);
  }
}

// The signed-in user with their role, or null. Screens that turn people away
// need the role, not just the id.
export function userFromRequest(db, request) {
  const token = tokenFromRequest(request);
  const userId = token === null ? null : (getSession(token)?.userId ?? null);
  if (userId === null) return null;

  return db.prepare('SELECT id, name, role, language FROM users WHERE id = ? AND active = 1').get(userId) ?? null;
}
