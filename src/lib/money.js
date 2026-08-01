export function parseRands(input) {
  const [rands, cents = '0'] = input.split('.');
  const centsPadded = cents.padEnd(2, '0');
  return Number(rands) * 100 + Number(centsPadded);
}

export function formatRands(cents) {
  const rands = Math.floor(cents / 100);
  const remainder = cents % 100;
  return `R${rands}.${String(remainder).padStart(2, '0')}`;
}
