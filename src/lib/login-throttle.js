// Stops a 4-digit PIN being walked through by script. Five wrong tries from
// the same place, then a minute of silence. In memory only: a process restart
// clears it, which is fine — the till PC is restarted rarely, and the lock is
// a speed bump not a vault.

const attempts = new Map();

export function resetLoginThrottle() {
  attempts.clear();
}

export function isLocked(key, now = Date.now()) {
  const entry = attempts.get(key);
  if (!entry?.lockedUntil) return false;

  if (now < entry.lockedUntil) return true;

  // The minute is up. Forget the lock so the next try starts a clean count.
  attempts.delete(key);
  return false;
}

export function recordFailure(key, { limit = 5, lockMs = 60_000, now = Date.now() } = {}) {
  const entry = attempts.get(key) ?? { count: 0, lockedUntil: 0 };
  entry.count += 1;

  if (entry.count >= limit) {
    entry.lockedUntil = now + lockMs;
    entry.count = 0;
  }

  attempts.set(key, entry);
}

export function clearFailures(key) {
  attempts.delete(key);
}
