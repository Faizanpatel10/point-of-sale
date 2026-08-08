// Settings the shopkeeper owns: the things that change without the software
// changing. Stored as TEXT, one row per key.

// The two thermal rolls a spaza would ever buy, and the characters that fit
// across each at the printer's default font.
const PAPER_COLUMNS = { 58: 32, 80: 48 };

// Defaults are what the shop looks like before anyone has been to the settings
// screen. Deliberately not silently plausible for anything that goes on a tax
// document — the shop name reads as an instruction until it is set.
const DEFAULTS = {
  shop_name: '',
  shop_address: '',
  vat_number: '',
  receipt_paper_mm: '58',
};

export function getSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function getSettings(db) {
  const stored = Object.fromEntries(
    db.prepare('SELECT key, value FROM settings').all().map((row) => [row.key, row.value])
  );

  return { ...DEFAULTS, ...stored };
}

// Only the keys handed in are touched, so saving the shop's address cannot
// wipe the adjustment threshold sitting in the same table.
export function saveSettings(db, values) {
  const upsert = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  );

  db.transaction(() => {
    for (const [key, value] of Object.entries(values)) upsert.run(key, String(value));
  })();
}

// Anything unrecognised falls back to the narrow roll: too narrow only wraps,
// too wide runs the total off the edge of the paper.
export function receiptColumns(paperMm) {
  return PAPER_COLUMNS[paperMm] ?? PAPER_COLUMNS[58];
}

export const PAPER_SIZES = Object.keys(PAPER_COLUMNS);
