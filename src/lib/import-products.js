import { parseRands } from './money.js';
import { createProduct, addBarcode, findAnyByBarcode } from './products.js';
import { Refusal, isRefusal } from './refusal.js';
import { t } from './strings.js';

// t() takes no parameters, so the line number is put in front here.
const lineMessage = (line, text) => `${t('import.line')} ${line}: ${text}`;

const VAT = new Set(['STD', 'ZER', 'EXE']);
const SELL_BY = new Set(['EACH', 'WEIGHT']);

function parseCsv(text) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];

    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    if (char === '\r') continue;
    field += char;
  }

  if (quoted) {
    throw new Refusal('INVALID', t('import.quoteOpen'));
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
}

function barcodesIn(value) {
  return [
    ...new Set(
      String(value)
        .split(/[;|]/)
        .map((code) => code.trim())
        .filter((code) => code !== '')
    ),
  ];
}

function cell(row, index) {
  return index === null ? '' : String(row[index] ?? '').trim();
}

function columnIndex(header, name) {
  const index = header.indexOf(name);
  return index === -1 ? null : index;
}

export function importProducts(db, csvText) {
  const rows = parseCsv(String(csvText ?? ''));
  if (rows.length === 0) {
    throw new Refusal('INVALID', t('import.empty'));
  }

  const header = rows[0].map((name) => String(name).trim().toLowerCase());
  const nameCol = columnIndex(header, 'name');
  const priceCol = columnIndex(header, 'price');
  const vatCol = columnIndex(header, 'vat');

  if (nameCol === null || priceCol === null || vatCol === null) {
    throw new Refusal('INVALID', t('import.columns'));
  }

  const barcodeCol = columnIndex(header, 'barcode');
  const sellByCol = columnIndex(header, 'sell_by');
  const categoryCol = columnIndex(header, 'category');
  const costCol = columnIndex(header, 'cost');

  const categoryOf = db.prepare('SELECT id FROM categories WHERE name = ? COLLATE NOCASE');

  return db.transaction(() => {
    let created = 0;
    let barcodes = 0;
    const seen = new Set();

    for (let i = 1; i < rows.length; i += 1) {
      const line = i + 1;
      const row = rows[i];
      const name = cell(row, nameCol);
      if (name === '') {
        throw new Refusal('INVALID', lineMessage(line, t('import.nameNeeded')));
      }

      const vat = cell(row, vatCol).toUpperCase();
      if (!VAT.has(vat)) {
        throw new Refusal('INVALID', lineMessage(line, t('import.vatNeeded')));
      }

      let priceCents;
      try {
        priceCents = parseRands(cell(row, priceCol));
      } catch (error) {
        if (!isRefusal(error)) throw error;
        throw new Refusal('INVALID', lineMessage(line, t('import.badPrice')));
      }

      const sellByRaw = cell(row, sellByCol).toUpperCase();
      const sellBy = sellByRaw === '' ? 'EACH' : sellByRaw;
      if (!SELL_BY.has(sellBy)) {
        throw new Refusal('INVALID', lineMessage(line, t('import.sellBy')));
      }

      let costCents = 0;
      const costRaw = cell(row, costCol);
      if (costRaw !== '') {
        try {
          costCents = parseRands(costRaw);
        } catch (error) {
          if (!isRefusal(error)) throw error;
          throw new Refusal('INVALID', lineMessage(line, t('import.badCost')));
        }
      }

      let categoryId = null;
      const categoryName = cell(row, categoryCol);
      if (categoryName !== '') {
        const category = categoryOf.get(categoryName);
        if (!category) {
          throw new Refusal('INVALID', lineMessage(line, `${t('import.noCategory')} "${categoryName}".`));
        }
        categoryId = category.id;
      }

      const codes = barcodesIn(cell(row, barcodeCol));
      for (const barcode of codes) {
        if (seen.has(barcode) || findAnyByBarcode(db, barcode)) {
          throw new Refusal('INVALID', lineMessage(line, `${t('import.barcodeTaken')} ${barcode}`));
        }
        seen.add(barcode);
      }

      const id = createProduct(db, {
        name,
        sell_by: sellBy,
        vat_code: vat,
        price_cents: priceCents,
        cost_cents: costCents,
        category_id: categoryId,
      });
      created += 1;

      for (const barcode of codes) {
        try {
          addBarcode(db, id, barcode);
        } catch (error) {
          if (!isRefusal(error)) throw error;
          throw new Refusal('INVALID', lineMessage(line, error.message));
        }
        barcodes += 1;
      }
    }

    return { created, barcodes };
  })();
}
