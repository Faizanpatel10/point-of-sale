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
    throw new Error('A weighed product cannot be broken out of a pack');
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

  return Number(result.lastInsertRowid);
}

export function addBarcode(db, productId, barcode) {
  const result = db
    .prepare('INSERT INTO product_barcodes (product_id, barcode) VALUES (?, ?)')
    .run(productId, barcode);

  return Number(result.lastInsertRowid);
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
        WHERE product_barcodes.barcode = ?`
    )
    .get(barcode);

  return product ?? null;
}
