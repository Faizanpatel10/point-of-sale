import { addPercentage, sumCents } from './money.js';

// Where the money rules live. Pure arithmetic, like cart.js — the rate and the
// payments are handed in, so nothing here reads the database or the clock.

// The amount added on top of a card payment, not the new total.
//
// The rate is a parameter rather than a constant because it lives in settings:
// the card provider decides what may be passed on, and that can change without
// the software changing.
//
// Routed through addPercentage so the surcharge rounds the same way as every
// other percentage in the system, then the original is taken back off to leave
// the surcharge alone.
export function cardSurcharge(amountCents, ratePercent) {
  return addPercentage(amountCents, ratePercent) - amountCents;
}

// What the customer actually handed over, across every method they used.
// Split payments are ordinary here, not a special case.
export function paymentsTotal(payments) {
  return sumCents(
    payments.map((payment) => payment.amount_cents + (payment.surcharge_cents ?? 0))
  );
}

// The rule that decides whether a sale may be recorded at all.
//
// An adjustment carries the positive amount that was deliberately not
// collected — R1.50 rounded away is an adjustment of 150 — so payments and
// adjustments together account for every cent of the total.
//
// Exact, in both directions. Over is as wrong as under: money the till cannot
// account for is money nobody can explain at cash-up.
export function isBalanced(totalCents, payments, adjustments = []) {
  const settled =
    paymentsTotal(payments) + sumCents(adjustments.map((adjustment) => adjustment.amount_cents));

  return settled === totalCents;
}

export function changeDue(cashGivenCents, amountOwedCents) {
  // Throws rather than returning a negative, which would read as change owed
  // to the shop and could be handed to a customer as a number.
  if (cashGivenCents < amountOwedCents) {
    throw new Error('Cash given is less than the amount owed');
  }

  return cashGivenCents - amountOwedCents;
}
