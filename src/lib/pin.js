import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LENGTH = 64;

export function hashPin(pin) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(pin, salt, KEY_LENGTH).toString('hex');
  return { hash, salt };
}

export function verifyPin(pin, hash, salt) {
  const candidate = scryptSync(pin, salt, KEY_LENGTH);
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
