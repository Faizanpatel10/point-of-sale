import { Refusal } from './refusal.js';
import { addPercentage, formatRands } from './money.js';
import { changeProductPrice } from './prices.js';
import { shopDayBounds } from './when.js';
import { t } from './strings.js';

// Cost per single unit in integer cents, rounded half-up to the nearest cent.
export function unitCostFromPack(costPerPackCents, packSize) {
  if (!Number.isSafeInteger(costPerPackCents) || costPerPackCents <= 0) {
    throw new Refusal('INVALID', t('purchases.badCost'));
  }
  if (!Number.isSafeInteger(packSize) || packSize <= 0) {
    throw new Refusal('INVALID', t('purchases.badPackSize'));
  }
  return Math.floor((2 * costPerPackCents + packSize) / (2 * packSize));
}

// Gross margin as tenths of a percent using integer arithmetic only
// (e.g. 176 => 17.6%, 59 => 5.9%, negative if selling below cost).
export function marginTenthsPct(costCents, priceCents) {
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return 0;
  const profit = priceCents - costCents;
  const sign = profit < 0 ? -1 : 1;
  const absNum = Math.abs(profit) * 1000;
  const rounded = Math.floor((2 * absNum + priceCents) / (2 * priceCents));
  return sign * rounded;
}

export function formatMarginPct(tenths) {
  const sign = tenths < 0 ? '-' : '';
  const abs = Math.abs(tenths);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10}%`;
}

export function findOrCreateSupplier(db, { name, contact = null, address = null }) {
  const clean = String(name ?? '').trim();
  if (clean === '') throw new Refusal('INVALID', t('purchases.supplierNeeded'));
  const existing = db.prepare('SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE').get(clean);
  if (existing) return existing.id;
  return db
    .prepare('INSERT INTO suppliers (name, contact, address) VALUES (?, ?, ?)')
    .run(clean, contact ? String(contact).trim() : null, address ? String(address).trim() : null)
    .lastInsertRowid;
}

export function listSuppliers(db) {
  return db.prepare('SELECT id, name, contact, address FROM suppliers WHERE active = 1 ORDER BY name').all();
}

export function recordPurchase(
  db,
  { supplierId, invoiceNumber, date, items, userId, now = new Date() }
) {
  const invoice = String(invoiceNumber ?? '').trim();
  if (invoice === '') throw new Refusal('INVALID', t('purchases.invoiceNeeded'));
  try {
    shopDayBounds(date);
  } catch {
    throw new Refusal('INVALID', t('reports.badDate'));
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Refusal('INVALID', t('purchases.itemsNeeded'));
  }

  const supplier = db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(supplierId);
  if (!supplier) throw new Refusal('INVALID', t('purchases.supplierNeeded'));

  // Checked inside the transaction that writes, so two copies of one
  // invoice cannot both pass. Capitals and spaces are ignored because the
  // number is copied off paper by different people; another supplier's
  // invoice with the same number is a different invoice.
  const sameNumber = (text) => String(text).replace(/\s+/g, '').toLowerCase();
  const write = db.transaction(() => {
    const earlier = db
      .prepare(
        `SELECT purchases.invoice_number, purchases.date, purchases.total_cents, users.name AS user_name
           FROM purchases JOIN users ON users.id = purchases.captured_by
          WHERE purchases.supplier_id = ?`
      )
      .all(supplier.id)
      .find((row) => sameNumber(row.invoice_number) === sameNumber(invoice));
    if (earlier) {
      throw new Refusal(
        'INVALID',
        `${t('purchases.duplicateInvoice')} ${supplier.name}, ${earlier.invoice_number}, ${earlier.date}, ${formatRands(earlier.total_cents)}, ${earlier.user_name}. ${t('purchases.duplicateInvoiceHelp')}`
      );
    }

    const resolved = items.map((item) => {
      const product = db
        .prepare(
          `SELECT products.*, categories.default_markup_pct
             FROM products
             LEFT JOIN categories ON categories.id = products.category_id
            WHERE products.id = ? AND products.active = 1`
        )
        .get(item.productId);
      if (!product) throw new Refusal('INVALID', t('purchases.badProduct'));
      if (!Number.isSafeInteger(item.qtyPacks) || item.qtyPacks <= 0) {
        throw new Refusal('INVALID', t('purchases.badQty'));
      }
      if (!Number.isSafeInteger(item.packSize) || item.packSize <= 0) {
        throw new Refusal('INVALID', t('purchases.badPackSize'));
      }
      if (!Number.isSafeInteger(item.costPerPackCents) || item.costPerPackCents <= 0) {
        throw new Refusal('INVALID', t('purchases.badCost'));
      }
      const unitCostCents = unitCostFromPack(item.costPerPackCents, item.packSize);
      const lineTotalCents = item.qtyPacks * item.costPerPackCents;
      const newPriceCents = item.newPriceCents ?? null;
      if (newPriceCents !== null && (!Number.isSafeInteger(newPriceCents) || newPriceCents <= 0)) {
        throw new Refusal('INVALID', t('products.badPrice'));
      }
      return { product, ...item, unitCostCents, lineTotalCents, newPriceCents };
    });

    const totalCents = resolved.reduce((sum, row) => sum + row.lineTotalCents, 0);
    const stamp = now.toISOString();

    const purchaseId = db
      .prepare(
        `INSERT INTO purchases (supplier_id, invoice_number, date, total_cents, captured_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(supplier.id, invoice, date, totalCents, userId, stamp).lastInsertRowid;

    const addItem = db.prepare(
      `INSERT INTO purchase_items
         (purchase_id, product_id, qty_packs, pack_size, cost_per_pack_cents, unit_cost_cents, line_total_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const addStock = db.prepare(
      `INSERT INTO stock_movements (product_id, type, qty_change, reference, reason, datetime, user_id)
       VALUES (?, 'PURCHASE', ?, ?, ?, ?, ?)`
    );
    const updateProductCost = db.prepare('UPDATE products SET cost_cents = ?, pack_size = ? WHERE id = ?');

    const alerts = [];
    for (const row of resolved) {
      addItem.run(
        purchaseId,
        row.product.id,
        row.qtyPacks,
        row.packSize,
        row.costPerPackCents,
        row.unitCostCents,
        row.lineTotalCents
      );

      // EACH adds single units; WEIGHT pack_size is in kg so convert to stored grams.
      const stockIncrease =
        row.product.sell_by === 'WEIGHT' ? row.qtyPacks * row.packSize * 1000 : row.qtyPacks * row.packSize;
      addStock.run(row.product.id, stockIncrease, invoice, supplier.name, stamp, userId);

      const oldCostCents = row.product.cost_cents ?? 0;
      updateProductCost.run(row.unitCostCents, row.packSize, row.product.id);

      let finalPriceCents = row.product.price_cents;
      if (row.newPriceCents !== null && row.newPriceCents !== row.product.price_cents) {
        changeProductPrice(db, row.product.id, row.newPriceCents, userId, { now });
        finalPriceCents = row.newPriceCents;
      }

      const costRose = oldCostCents > 0 && row.unitCostCents > oldCostCents;
      const belowCost = row.unitCostCents >= finalPriceCents;
      if (costRose || belowCost) {
        const markup = row.product.default_markup_pct ?? 25;
        alerts.push({
          productId: row.product.id,
          productName: row.product.name,
          oldCostCents,
          newCostCents: row.unitCostCents,
          priceCents: finalPriceCents,
          oldMarginTenths: oldCostCents > 0 ? marginTenthsPct(oldCostCents, finalPriceCents) : null,
          newMarginTenths: marginTenthsPct(row.unitCostCents, finalPriceCents),
          suggestedPriceCents: addPercentage(row.unitCostCents, markup),
        });
      }
    }

    return { purchaseId, totalCents, alerts };
  });

  return write();
}

export function listPurchases(db, { limit = 50 } = {}) {
  return db
    .prepare(
      `SELECT purchases.id, purchases.invoice_number, purchases.date, purchases.total_cents,
              suppliers.name AS supplier_name, users.name AS user_name
         FROM purchases
         JOIN suppliers ON suppliers.id = purchases.supplier_id
         JOIN users ON users.id = purchases.captured_by
        ORDER BY purchases.date DESC, purchases.id DESC
        LIMIT ?`
    )
    .all(limit);
}

export function getPurchase(db, id) {
  const purchase = db
    .prepare(
      `SELECT purchases.*, suppliers.name AS supplier_name, users.name AS user_name
         FROM purchases
         JOIN suppliers ON suppliers.id = purchases.supplier_id
         JOIN users ON users.id = purchases.captured_by
        WHERE purchases.id = ?`
    )
    .get(id);
  if (!purchase) return null;

  const items = db
    .prepare(
      `SELECT purchase_items.*, products.name AS product_name, products.sell_by,
              products.price_cents AS current_price_cents,
              categories.default_markup_pct
         FROM purchase_items
         JOIN products ON products.id = purchase_items.product_id
         LEFT JOIN categories ON categories.id = products.category_id
        WHERE purchase_items.purchase_id = ?
        ORDER BY purchase_items.id`
    )
    .all(id)
    .map((item) => {
      const markup = item.default_markup_pct ?? 25;
      const marginTenths = marginTenthsPct(item.unit_cost_cents, item.current_price_cents);
      return {
        ...item,
        marginTenths,
        suggestedPriceCents: addPercentage(item.unit_cost_cents, markup),
      };
    });

  return { ...purchase, items };
}

// Active products whose cost is known and whose current margin is thin (< 10%)
// or below half their category's default markup target.
export function marginAlerts(db) {
  const rows = db
    .prepare(
      `SELECT products.id, products.name, products.cost_cents, products.price_cents,
              categories.default_markup_pct
         FROM products
         LEFT JOIN categories ON categories.id = products.category_id
        WHERE products.active = 1 AND products.cost_cents IS NOT NULL AND products.cost_cents > 0`
    )
    .all();

  return rows
    .map((row) => {
      const markup = row.default_markup_pct ?? 25;
      const marginTenths = marginTenthsPct(row.cost_cents, row.price_cents);
      return {
        productId: row.id,
        productName: row.name,
        costCents: row.cost_cents,
        priceCents: row.price_cents,
        marginTenths,
        suggestedPriceCents: addPercentage(row.cost_cents, markup),
      };
    })
    .filter((row) => row.marginTenths < 100)
    .sort((a, b) => a.marginTenths - b.marginTenths || a.productName.localeCompare(b.productName));
}
