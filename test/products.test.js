import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import {
  createProduct,
  addBarcode,
  findByBarcode,
  searchByName,
  updateProduct,
  deactivateProduct,
  listTiles,
  linkChildProduct,
  costPerChildUnit,
} from '../src/lib/products.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function freshDatabase() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

test('createProduct returns the new id', () => {
  const db = freshDatabase();

  const id = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });

  const row = db.prepare('SELECT name, price_cents, vat_code FROM products WHERE id = ?').get(id);
  assert.deepEqual(row, { name: 'Brown bread', price_cents: 1750, vat_code: 'ZER' });

  db.close();
});

test('findByBarcode returns the product', () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Coke 2L',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 2499,
  });
  addBarcode(db, id, '6001234567890');

  const product = findByBarcode(db, '6001234567890');

  assert.equal(product.id, id);
  assert.equal(product.name, 'Coke 2L');
  assert.equal(product.price_cents, 2499);

  db.close();
});

test('findByBarcode ignores a deactivated product', () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Discontinued cooldrink',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 1500,
  });
  addBarcode(db, id, '6009999999999');
  deactivateProduct(db, id);

  assert.equal(findByBarcode(db, '6009999999999'), null);

  db.close();
});

test('findByBarcode returns null for an unknown barcode', () => {
  const db = freshDatabase();

  assert.equal(findByBarcode(db, '0000000000000'), null);

  db.close();
});

test('searchByName matches partial text, ignoring case', () => {
  const db = freshDatabase();
  for (const name of ['Brown bread', 'White BREAD', 'Milk 1L']) {
    createProduct(db, { name, sell_by: 'EACH', vat_code: 'ZER', price_cents: 1000 });
  }

  const names = searchByName(db, 'bre').map((product) => product.name).sort();

  assert.deepEqual(names, ['Brown bread', 'White BREAD']);

  db.close();
});

test('updateProduct changes only the fields given', () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Sugar 2kg',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 3999,
    cost_cents: 3100,
  });

  updateProduct(db, id, { price_cents: 4250 });

  const row = db
    .prepare('SELECT name, price_cents, cost_cents, vat_code, active FROM products WHERE id = ?')
    .get(id);
  assert.deepEqual(row, {
    name: 'Sugar 2kg',
    price_cents: 4250,
    cost_cents: 3100,
    vat_code: 'STD',
    active: 1,
  });

  db.close();
});

test('deactivateProduct keeps the row', () => {
  const db = freshDatabase();
  const id = createProduct(db, {
    name: 'Discontinued sweets',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 250,
  });

  deactivateProduct(db, id);

  const row = db.prepare('SELECT name, active FROM products WHERE id = ?').get(id);
  assert.deepEqual(row, { name: 'Discontinued sweets', active: 0 });

  db.close();
});

test('listTiles returns active tiled products in order', () => {
  const db = freshDatabase();
  const tile = (name, tile_order) =>
    createProduct(db, { name, sell_by: 'EACH', vat_code: 'ZER', price_cents: 500, tile_order });

  tile('Loose sweets', 2);
  tile('Single cigarette', 1);
  createProduct(db, { name: 'Not on grid', sell_by: 'EACH', vat_code: 'STD', price_cents: 900 });
  const retired = tile('Old tile', 3);
  deactivateProduct(db, retired);

  const names = listTiles(db).map((product) => product.name);

  assert.deepEqual(names, ['Single cigarette', 'Loose sweets']);

  db.close();
});

function pack(db, name = 'PS 20s', cost_cents = 4300) {
  return createProduct(db, {
    name,
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 5500,
    cost_cents,
  });
}

function single(db, name = 'PS single') {
  return createProduct(db, { name, sell_by: 'EACH', vat_code: 'STD', price_cents: 350 });
}

test('linkChildProduct sets the parent and the conversion factor', () => {
  const db = freshDatabase();
  const parentId = pack(db);
  const childId = single(db);

  linkChildProduct(db, childId, parentId, 20);

  const row = db
    .prepare('SELECT parent_product_id, units_per_parent FROM products WHERE id = ?')
    .get(childId);
  assert.deepEqual(row, { parent_product_id: parentId, units_per_parent: 20 });

  db.close();
});

test('a product cannot be its own parent', () => {
  const db = freshDatabase();
  const id = pack(db);

  assert.throws(() => linkChildProduct(db, id, id, 20));

  db.close();
});

test('pack breaking is one level deep only', () => {
  const db = freshDatabase();
  const caseOf10Packs = pack(db, 'PS case of 10', 43000);
  const singlePack = single(db, 'PS 20s');
  const cigarette = single(db, 'PS single');

  linkChildProduct(db, singlePack, caseOf10Packs, 10);

  assert.throws(() => linkChildProduct(db, cigarette, singlePack, 20));

  db.close();
});

test('pack breaking is one level deep whichever order the links are made', () => {
  const db = freshDatabase();
  const caseOf10Packs = pack(db, 'PS case of 10', 43000);
  const singlePack = single(db, 'PS 20s');
  const cigarette = single(db, 'PS single');

  linkChildProduct(db, cigarette, singlePack, 20);

  assert.throws(() => linkChildProduct(db, singlePack, caseOf10Packs, 10));

  db.close();
});

test('costPerChildUnit divides the pack cost by the conversion factor', () => {
  const db = freshDatabase();
  const parentId = pack(db, 'PS 20s', 4300);
  const childId = single(db);
  linkChildProduct(db, childId, parentId, 20);

  assert.equal(costPerChildUnit(db, childId), 215);

  db.close();
});

test('costPerChildUnit rounds half up', () => {
  const db = freshDatabase();

  const roundsUp = single(db, 'Rounds up');
  linkChildProduct(db, roundsUp, pack(db, 'Pack 4295', 4295), 20);
  assert.equal(costPerChildUnit(db, roundsUp), 215, '214.75 rounds to 215');

  const roundsDown = single(db, 'Rounds down');
  linkChildProduct(db, roundsDown, pack(db, 'Pack 4285', 4285), 20);
  assert.equal(costPerChildUnit(db, roundsDown), 214, '214.25 rounds to 214');

  db.close();
});

test('createProduct rejects a weighed product broken from a pack', () => {
  const db = freshDatabase();
  const pack = createProduct(db, {
    name: 'Tomatoes 5kg box',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 8000,
  });

  assert.throws(() =>
    createProduct(db, {
      name: 'Loose tomatoes',
      sell_by: 'WEIGHT',
      vat_code: 'ZER',
      price_cents: 2500,
      parent_product_id: pack,
      units_per_parent: 5,
    })
  );

  db.close();
});

test('createProduct rejects a missing price', () => {
  const db = freshDatabase();

  assert.throws(() =>
    createProduct(db, { name: 'Mystery item', sell_by: 'EACH', vat_code: 'STD' })
  );

  db.close();
});
