import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createProduct, linkChildProduct } from '../src/lib/products.js';
import { stockLevel, receiveStock, breakPack } from '../src/lib/stock.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function start(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
  };
  return { base, stop };
}

const post = (base, path, fields, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
const get = (base, path, cookie = '') => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('owner can add and update categories and their default markup percentages from Settings', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  createUser(db, { name: 'Mo', pin: '2222', role: 'manager' });
  const { base, stop } = await start(db);

  try {
    const owner = await signIn(base, 'Faizan', '1998');
    const manager = await signIn(base, 'Mo', '2222');

    const settingsHtml = await (await get(base, '/settings', owner)).text();
    assert.ok(settingsHtml.includes('href="/settings/categories"'), 'Settings links to categories');

    const denied = await get(base, '/settings/categories', manager);
    assert.equal(denied.status, 403);

    const added = await post(base, '/settings/categories', { name: 'Bakery', default_markup_pct: '40' }, owner);
    assert.equal(added.status, 302);
    const created = db.prepare('SELECT id, name, default_markup_pct FROM categories WHERE name = ?').get('Bakery');
    assert.equal(created.default_markup_pct, 40);

    const updated = await post(
      base,
      `/settings/categories/${created.id}`,
      { name: 'Fresh Bakery', default_markup_pct: '35' },
      owner
    );
    assert.equal(updated.status, 302);
    const after = db.prepare('SELECT name, default_markup_pct FROM categories WHERE id = ?').get(created.id);
    assert.deepEqual({ ...after }, { name: 'Fresh Bakery', default_markup_pct: 35 });

    const badMarkup = await post(base, '/settings/categories', { name: 'Bad', default_markup_pct: '-10' }, owner);
    assert.equal(badMarkup.status, 400);

    const dup = await post(base, '/settings/categories', { name: 'Fresh Bakery', default_markup_pct: '20' }, owner);
    assert.equal(dup.status, 400);
  } finally {
    await stop();
  }
});

test('breakPack atomically takes packs off the parent and adds loose units to the child', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const packId = createProduct(db, { name: 'Cigarettes 20 pack', sell_by: 'EACH', vat_code: 'ZER', price_cents: 4500 });
  const looseId = createProduct(db, { name: 'Single cigarette', sell_by: 'EACH', vat_code: 'ZER', price_cents: 300 });
  linkChildProduct(db, looseId, packId, 20);
  receiveStock(db, { productId: packId, qty: 5, userId: owner });

  breakPack(db, { childProductId: looseId, packs: 2, userId: owner });

  assert.equal(stockLevel(db, packId), 3);
  assert.equal(stockLevel(db, looseId), 40);
  const types = db.prepare(
    `SELECT type FROM stock_movements WHERE reason LIKE 'Opened%' ORDER BY product_id`
  ).all().map((row) => row.type);
  assert.deepEqual(types, ['BREAK_PACK', 'BREAK_PACK']);
  assert.throws(() => breakPack(db, { childProductId: looseId, packs: 0, userId: owner }));
  assert.throws(() => breakPack(db, { childProductId: packId, packs: 1, userId: owner }));
  db.close();
});

test('stock page offers Open packs for a linked child product and records both movements', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const packId = createProduct(db, { name: 'Coke 24 case', sell_by: 'EACH', vat_code: 'ZER', price_cents: 24000 });
  const canId = createProduct(db, { name: 'Coke can 330ml', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1300 });
  linkChildProduct(db, canId, packId, 24);
  receiveStock(db, { productId: packId, qty: 3, userId: owner });

  const { base, stop } = await start(db);
  try {
    const cookie = await signIn(base, 'Faizan', '1998');
    const page = await (await get(base, `/stock/${canId}`, cookie)).text();
    assert.match(page, /value="break_pack"/);
    assert.match(page, /Coke 24 case/);

    const done = await post(base, `/stock/${canId}`, { kind: 'break_pack', qty: '1' }, cookie);
    assert.equal(done.status, 302);
    assert.equal(stockLevel(db, packId), 2);
    assert.equal(stockLevel(db, canId), 24);
    const after = await (await get(base, `/stock/${canId}`, cookie)).text();
    assert.match(after, />Broke a pack</);
  } finally {
    await stop();
  }
});
