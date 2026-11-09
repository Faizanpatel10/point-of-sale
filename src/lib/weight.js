import { Refusal } from './refusal.js';

const GRAMS_PER_KG = 1000;

// Kilograms as typed on the scale display. Three decimals is one gram, which
// is the finest the shop's scale reads.
const KILOGRAMS_PATTERN = /^\d+(\.\d{1,3})?$/;

export function parseWeight(input) {
  if (!KILOGRAMS_PATTERN.test(input)) {
    throw new Refusal('BAD_QTY', `Invalid weight in kilograms: ${input}`);
  }

  const [kilograms, fraction = ''] = input.split('.');
  return Number(kilograms) * GRAMS_PER_KG + Number(fraction.padEnd(3, '0'));
}

// Weight is integer grams, price is integer cents per kilogram, and the
// result is integer cents. Rounding is half up, matching money.js.
export function weightLineTotal(pricePerKgCents, grams) {
  const numerator = pricePerKgCents * grams;
  return Math.floor((2 * numerator + GRAMS_PER_KG) / (2 * GRAMS_PER_KG));
}
