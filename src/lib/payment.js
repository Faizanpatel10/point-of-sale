import { sumCents } from './money.js';

// Where the money rules live. Pure arithmetic, like cart.js — the payments are
// handed in, so nothing here reads the database or the clock.
//
// There is deliberately no card surcharge anywhere in this module. Surcharging
// is prohibited in South Africa — PASA rules, the Visa and Mastercard scheme
// rules, and s23 of the Consumer Protection Act — so a card payment is just a
// payment.

// What the customer actually handed over, across every method they used.
// Split payments are ordinary here, not a special case.
export function paymentsTotal(payments) {
  return sumCents(payments.map((payment) => payment.amount_cents));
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
