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
