const RANDS_PATTERN = /^R?\d+(\.\d{1,2})?$/;

export function parseRands(input) {
  if (!RANDS_PATTERN.test(input)) {
    throw new Error(`Invalid rands string: ${input}`);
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

export function sumCents(centsList) {
  return centsList.reduce((total, cents) => total + cents, 0);
}

export function formatRands(cents) {
  const rands = Math.floor(cents / 100);
  const remainder = cents % 100;
  return `R${rands}.${String(remainder).padStart(2, '0')}`;
}
