import { Refusal } from './refusal.js';

// At most R9,999,999.99. Times the largest quantity the till accepts (six
// digits) that stays inside the range where JavaScript integers are exact.
const RANDS_PATTERN = /^R?\d{1,7}(\.\d{1,2})?$/;

export function parseRands(input) {
  if (!RANDS_PATTERN.test(input)) {
    throw new Refusal('BAD_AMOUNT', `Invalid rands string: ${input}`);
  }
  const stripped = input.startsWith('R') ? input.slice(1) : input;
  const [rands, cents = '0'] = stripped.split('.');
  const centsPadded = cents.padEnd(2, '0');
  return Number(rands) * 100 + Number(centsPadded);
}

export function addPercentage(cents, percent) {
  const numerator = cents * (100 + percent);
  const base = Math.floor(numerator / 100);
  const remainder = numerator % 100;
  return remainder * 2 >= 100 ? base + 1 : base;
}

// Cash rounds to the nearest 5c because the smallest coin is 5c. Nearest
// rather than always down, so over a day the differences net toward zero.
// Integer arithmetic: remainders 1-2 fall, 3-4 rise, and 2.5 cannot occur.
export function roundToFiveCents(cents) {
  return Math.floor((2 * cents + 5) / 10) * 5;
}

export function sumCents(centsList) {
  return centsList.reduce((total, cents) => total + cents, 0);
}

export function formatRands(cents) {
  // Absolute first: Math.floor(-50 / 100) is -1 in JavaScript, which would
  // print "R-1.-50" for a credit overpayment. The sign belongs once, in front.
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const rands = Math.floor(absolute / 100);
  const remainder = absolute % 100;
  return `R${sign}${rands}.${String(remainder).padStart(2, '0')}`;
}
