export function parseRands(input) {
  const [rands, cents] = input.split('.');
  return Number(rands) * 100 + Number(cents);
}

export function formatRands(cents) {
  const rands = Math.floor(cents / 100);
  const remainder = cents % 100;
  return `R${rands}.${String(remainder).padStart(2, '0')}`;
}
