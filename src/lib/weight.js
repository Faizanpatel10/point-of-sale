const GRAMS_PER_KG = 1000;

// Weight is integer grams, price is integer cents per kilogram, and the
// result is integer cents. Rounding is half up, matching money.js.
export function weightLineTotal(pricePerKgCents, grams) {
  const numerator = pricePerKgCents * grams;
  return Math.floor((2 * numerator + GRAMS_PER_KG) / (2 * GRAMS_PER_KG));
}
