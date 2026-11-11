import { formatRands, sumCents } from './money.js';
import { getSettings, receiptColumns } from './settings.js';
import { vatInPriceCents } from './vat.js';

// Receipts are tax documents and are always in English, whatever language the
// till itself speaks — so nothing in here goes through t(), deliberately.

const TYPE_LABELS = { ROUNDING: 'Rounding', DISCOUNT: 'Discount', GIVEAWAY: 'Giveaway' };
const METHOD_LABELS = { CASH: 'Cash', CARD: 'Card', EFT: 'EFT', CREDIT: 'Credit' };
const VAT_LABELS = { STD: 'VAT 15%', ZER: 'Zero-rated', EXE: 'Exempt' };
const ABRIDGED_INVOICE_ABOVE_CENTS = 5000;

export function receiptData(db, saleId) {
  const sale = db
    .prepare(
      `SELECT sales.*, users.name AS cashier
         FROM sales JOIN users ON users.id = sales.user_id
        WHERE sales.id = ?`
    )
    .get(saleId);
  if (!sale) return null;

  const settings = getSettings(db);

  return {
    // Loud when unset: a plausible default silently printed on a tax document
    // would be worse than an obviously wrong one.
    shopName: settings.shop_name || 'SET SHOP NAME IN SETTINGS',
    shopAddress: settings.shop_address,
    vatNumber: settings.vat_number,
    // The paper is a property of the shop's printer, not of this code.
    widthColumns: receiptColumns(settings.receipt_paper_mm),
    saleNumber: sale.sale_number,
    datetime: sale.datetime,
    status: sale.status,
    voidReason: sale.void_reason,
    cashier: sale.cashier,
    totalCents: sale.total_cents,
    // Only a sale over R5,000 stores a buyer, and only that sale prints as a
    // full tax invoice.
    invoice:
      sale.invoice_name === null
        ? null
        : { name: sale.invoice_name, address: sale.invoice_address, vatNumber: sale.invoice_vat_number },
    lines: db
      .prepare(
        `SELECT description, sell_by, qty, unit_price_cents, line_total_cents, vat_code
           FROM sale_items WHERE sale_id = ? ORDER BY id`
      )
      .all(saleId),
    payments: db
      .prepare('SELECT method, amount_cents FROM payments WHERE sale_id = ? ORDER BY id')
      .all(saleId),
    adjustments: db
      .prepare('SELECT type, amount_cents, reason FROM adjustments WHERE sale_id = ? ORDER BY id')
      .all(saleId),
  };
}

// Stored as UTC ISO; printed in shop-local time, because the paper is read
// against the clock on the wall. Formatting only — no arithmetic on it.
function localStamp(iso) {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

// An adjustment stores the amount not collected as positive, so on paper it
// prints negative — and a cash-rounding that collected extra prints as a plus,
// keeping the printed column sum equal to what changed hands.
const signedRands = (cents) => (cents > 0 ? '-' : '+') + formatRands(Math.abs(cents));

// Breaks on spaces so an address reaches the paper's edge and continues on the
// next line rather than being cut off mid-word.
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line === '') line = word.slice(0, width);
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word.slice(0, width);
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

export function receiptText(data, { width = data.widthColumns ?? 32, changeCents = null } = {}) {
  const divider = '-'.repeat(width);
  const centre = (text) => text.padStart(Math.floor((width + text.length) / 2));
  // Left text and right-edge money on one line; the left side gives way.
  const row = (left, right) => {
    const clipped = left.length + right.length >= width ? left.slice(0, width - right.length - 1) : left;
    return clipped + right.padStart(width - clipped.length);
  };

  const out = [centre(data.shopName)];
  // The supplier's address and VAT number belong on a tax invoice, so they sit
  // at the top where SARS and the customer both expect them.
  if (data.shopAddress) out.push(...wrap(data.shopAddress, width).map(centre));
  if (data.vatNumber) out.push(centre(`VAT No: ${data.vatNumber}`));
  out.push(divider);
  // Above R50 every slip is at least an abridged tax invoice; at R50 or less
  // it is a till slip, which still shows the VAT.
  if (data.invoice || data.totalCents > ABRIDGED_INVOICE_ABOVE_CENTS) out.push(centre('TAX INVOICE'));
  if (data.invoice) {
    out.push(...wrap(`Customer: ${data.invoice.name}`, width));
    out.push(...wrap(data.invoice.address, width));
    if (data.invoice.vatNumber) out.push(`Customer VAT No: ${data.invoice.vatNumber}`);
    out.push(divider);
  }
  if (data.status === 'VOID') {
    out.push(centre('*** VOID ***'));
    // Why it was voided goes on the paper: a void with no explanation is a
    // gap in the day's takings that nobody can account for later.
    if (data.voidReason) out.push(...wrap(data.voidReason, width));
  }
  out.push(row(`Sale ${data.saleNumber}`, localStamp(data.datetime)));
  out.push(`Cashier: ${data.cashier}`);
  out.push(divider);

  for (const line of data.lines) {
    out.push(line.description.slice(0, width));
    const quantity =
      line.sell_by === 'WEIGHT'
        ? `${line.qty} g @ ${formatRands(line.unit_price_cents)}/kg`
        : `${line.qty} @ ${formatRands(line.unit_price_cents)}`;
    out.push(row(`  ${quantity}`, formatRands(line.line_total_cents)));
    if (data.invoice) {
      out.push(row(`  ${VAT_LABELS[line.vat_code]}`, formatRands(vatInPriceCents(line.line_total_cents, line.vat_code))));
    }
  }

  out.push(divider);
  out.push(row('TOTAL', formatRands(data.totalCents)));
  const vatCents = sumCents(data.lines.map((line) => vatInPriceCents(line.line_total_cents, line.vat_code)));
  out.push(row('VAT included', formatRands(vatCents)));
  for (const adjustment of data.adjustments) {
    out.push(row(TYPE_LABELS[adjustment.type], signedRands(adjustment.amount_cents)));
  }
  for (const payment of data.payments) {
    out.push(row(METHOD_LABELS[payment.method], formatRands(payment.amount_cents)));
  }
  if (changeCents !== null) out.push(row('Change', formatRands(changeCents)));
  out.push(divider);

  return out.join('\n');
}

// ESC @ resets the printer, then the text, a few lines of feed so the last
// line clears the tear bar, then GS V B: a partial cut that leaves the slip
// hanging by a hinge instead of dropping on the floor.
export function receiptEscPos(text) {
  return Buffer.concat([
    Buffer.from([0x1b, 0x40]),
    Buffer.from(`${text}\n\n\n`, 'utf8'),
    Buffer.from([0x1d, 0x56, 0x42, 0x03]),
  ]);
}
