// Shop-wall clock. Ledger rows are stored in UTC; the book is photographed
// in the shop, so what is printed has to match Johannesburg, not the PC's
// timezone guess.

const ZONE = 'Africa/Johannesburg';

function parts(iso) {
  const date = new Date(iso);
  const seen = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const pick = (type) => seen.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    time: `${pick('hour')}:${pick('minute')}:${pick('second')}`,
  };
}

export function shopDate(iso) {
  if (!iso) return '';
  return parts(iso).date;
}

export function shopTime(iso) {
  if (!iso) return '';
  return parts(iso).time;
}

export function formatWhen(iso) {
  if (!iso) return '';
  const { date, time } = parts(iso);
  return `${date} ${time}`;
}
