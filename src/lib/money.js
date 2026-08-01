export function parseRands(input) {
  const [rands, cents] = input.split('.');
  return Number(rands) * 100 + Number(cents);
}
