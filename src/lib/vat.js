// Shelf prices include VAT, so the VAT on a standard-rated line is 15/115 of
// it — 3/23 — rounded to the nearest cent in whole-number arithmetic.
export function vatInPriceCents(priceCents, vatCode) {
  if (vatCode === 'STD') return Math.floor((priceCents * 6 + 23) / 46);
  if (vatCode === 'ZER' || vatCode === 'EXE') return 0;
  throw new Error(`Unknown VAT code ${JSON.stringify(vatCode)}: flag it for the accountant`);
}

// A SARS VAT registration number: ten digits, starting with 4.
export function isVatNumber(text) {
  return /^4\d{9}$/.test(String(text ?? ''));
}
