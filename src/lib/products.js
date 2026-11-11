import { Refusal } from './refusal.js';
import { t } from './strings.js';

const DEFAULTS = {
  name_gu: null,
  name_hi: null,
  category_id: null,
  cost_cents: 0,
  pack_size: 1,
  parent_product_id: null,
  units_per_parent: null,
  tile_order: null,
  active: 1,
};

export function createProduct(db, fields) {
  if (fields.sell_by === 'WEIGHT' && fields.parent_product_id != null) {
    throw new Refusal('INVALID', 'A weighed product cannot be broken out of a pack');
  }

  const result = db
    .prepare(
      `INSERT INTO products
         (name, name_gu, name_hi, category_id, sell_by, vat_code, cost_cents,
          price_cents, pack_size, parent_product_id, units_per_parent, tile_order, active)
       VALUES
         (@name, @name_gu, @name_hi, @category_id, @sell_by, @vat_code, @cost_cents,
          @price_cents, @pack_size, @parent_product_id, @units_per_parent, @tile_order, @active)`
    )
    .run({ ...DEFAULTS, ...fields });

  return result.lastInsertRowid;
}

// The till only reads an all-digit entry as a barcode, so anything else saved
// here could never be scanned.
export function addBarcode(db, productId, barcode) {
  if (!/^\d{1,20}$/.test(String(barcode ?? ''))) throw new Refusal('INVALID', t('products.barcodeBad'));
  const result = db
    .prepare('INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)')
    .run(productId, barcode);

  return result.lastInsertRowid;
}

// A product may carry several barcodes: the same line often ships with a new
// code, and both keep arriving on the shelf for months.
export function listBarcodes(db, productId) {
  return db
    .prepare('SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY id')
    .all(productId)
    .map((row) => row.barcode);
}

// Column names cannot be bound as parameters, so an update may only name
// columns from this list. Values are always bound.
const UPDATABLE = new Set(Object.keys(DEFAULTS).concat(['name', 'sell_by', 'vat_code', 'price_cents']));

export function updateProduct(db, id, fields) {
  const columns = Object.keys(fields);
  for (const column of columns) {
    if (!UPDATABLE.has(column)) {
      throw new Error(`Not an updatable product column: ${column}`);
    }
  }

  const assignments = columns.map((column) => `${column} = @${column}`).join(', ');
  const result = db
    .prepare(`UPDATE products SET ${assignments} WHERE id = @id`)
    .run({ ...fields, id });

  return result.changes;
}

// Products are never deleted: a deleted row breaks every past sale that
// referenced it.
export function deactivateProduct(db, id) {
  return db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id).changes;
}

export function linkChildProduct(db, childId, parentId, unitsPerParent) {
  // Compared as strings: ids arrive from a form as text and from the database
  // as numbers, and 3 !== '3' would let a product be its own parent.
  if (String(childId) === String(parentId)) {
    throw new Refusal('INVALID', 'A product cannot be broken out of itself');
  }

  // One level only, enforced from both ends: the parent may not itself be a
  // broken unit, and a product that already has children may not become one.
  // A divisor in costPerChildUnit: zero or text would make the unit cost
  // infinite or NaN.
  if (!/^[1-9]\d{0,5}$/.test(String(unitsPerParent ?? ''))) {
    throw new Refusal('INVALID', t('products.unitsBad'));
  }

  const child = db.prepare('SELECT sell_by FROM products WHERE id = ?').get(childId);
  if (child?.sell_by === 'WEIGHT') throw new Refusal('INVALID', t('products.weighedNoPack'));

  const parent = db.prepare('SELECT parent_product_id FROM products WHERE id = ?').get(parentId);
  if (!parent) throw new Refusal('INVALID', t('products.parentMissing'));
  if (parent.parent_product_id != null) {
    throw new Refusal('INVALID', 'Pack breaking is one level deep: that pack is already a broken unit');
  }

  const children = db
    .prepare('SELECT COUNT(*) AS n FROM products WHERE parent_product_id = ?')
    .get(childId).n;
  if (children > 0) {
    throw new Refusal('INVALID', 'Pack breaking is one level deep: that product is already broken into units');
  }

  return db
    .prepare('UPDATE products SET parent_product_id = ?, units_per_parent = ? WHERE id = ?')
    .run(parentId, Number(unitsPerParent), childId).changes;
}

// Cost of one broken-out unit, in whole cents.
//
// Rounding is half up, matching addPercentage in money.js — one convention
// across everything that touches money. Half up is unbiased, which matters
// because this figure is used in both directions: it feeds the margin alert
// (where understating cost hides a squeeze) and the suggested selling price
// (where overstating cost pushes shelf prices up).
//
// A pack of 20 at 4300c gives 215c exactly. At 4295c it is 214.75c, so 215c.
// The half cent left over stays in the pack cost, which is the recorded truth.
export function costPerChildUnit(db, childId) {
  const child = db
    .prepare(
      `SELECT parent.cost_cents AS pack_cost_cents, child.units_per_parent AS units
         FROM products AS child
         JOIN products AS parent ON parent.id = child.parent_product_id
        WHERE child.id = ?`
    )
    .get(childId);

  if (!child) return null;

  return Math.floor((2 * child.pack_cost_cents + child.units) / (2 * child.units));
}

export function listTiles(db) {
  return db
    .prepare(
      'SELECT * FROM products WHERE tile_order IS NOT NULL AND active = 1 ORDER BY tile_order'
    )
    .all();
}

export function listProducts(db, search = '', includeDeactivated = false) {
  return db
    .prepare(
      `SELECT products.*, categories.name AS category_name
         FROM products
         LEFT JOIN categories ON categories.id = products.category_id
        WHERE (products.active = 1 OR @includeDeactivated = 1)
          AND products.name LIKE @search
        ORDER BY products.active DESC, products.name`
    )
    .all({ search: `%${search}%`, includeDeactivated: includeDeactivated ? 1 : 0 });
}

// Unlike findByBarcode, this sees deactivated products too. Quick-add needs
// it: the barcode is UNIQUE, so a retired product still owns its barcode and
// the cashier has to be told rather than shown a duplicate-key error.
export function findAnyByBarcode(db, barcode) {
  const product = db
    .prepare(
      `SELECT products.* FROM products
         JOIN product_barcodes ON product_barcodes.product_id = products.id
        WHERE product_barcodes.barcode = ?`
    )
    .get(barcode);

  return product ?? null;
}

// Products that may be chosen as a pack: active, not themselves broken out of
// something else (one level only), and never the product being edited.
export function listParentCandidates(db, excludeId = null) {
  return db
    .prepare(
      `SELECT id, name FROM products
        WHERE active = 1 AND parent_product_id IS NULL AND id IS NOT ?
        ORDER BY name`
    )
    .all(excludeId);
}

export function reactivateProduct(db, id) {
  return db.prepare('UPDATE products SET active = 1 WHERE id = ?').run(id).changes;
}

export function searchByName(db, text) {
  return db
    .prepare('SELECT * FROM products WHERE name LIKE ? ORDER BY name')
    .all(`%${text}%`);
}

export function findByBarcode(db, barcode) {
  const product = db
    .prepare(
      `SELECT products.* FROM products
         JOIN product_barcodes ON product_barcodes.product_id = products.id
        WHERE product_barcodes.barcode = ? AND products.active = 1`
    )
    .get(barcode);

  return product ?? null;
}
