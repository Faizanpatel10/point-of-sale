import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const KEY_LENGTH = 64;

export function hashPin(pin) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(pin, salt, KEY_LENGTH).toString('hex');
  return { hash, salt };
}

// Checked in place of a real hash when the name typed is nobody's.
export const NOBODY = hashPin(randomBytes(16).toString('hex'));

// Checked wherever a person chooses a PIN. 'short' or 'obvious' names the
// problem; null means it will do.
export function pinProblem(pin) {
  const text = String(pin ?? '');
  if (!/^\d{4,}$/.test(text)) return 'short';

  const digits = [...text].map(Number);
  const steps = digits.slice(1).map((digit, i) => digit - digits[i]);
  if (steps.every((step) => step === 0)) return 'obvious';
  if (steps.every((step) => step === 1) || steps.every((step) => step === -1)) return 'obvious';
  if (text.length % 2 === 0 && text === text.slice(0, 2).repeat(text.length / 2)) return 'obvious';
  return null;
}

export function verifyPin(pin, hash, salt) {
  const candidate = scryptSync(pin, salt, KEY_LENGTH);
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
