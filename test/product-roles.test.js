import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createProduct, addBarcode, deactivateProduct } from '../src/lib/products.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function startApp() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Nomsa', pin: '2648', role: 'manager' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
  };
  return { db, base, bread, stop };
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const get = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

const NEW_PRODUCT = { name: 'Samp 1kg', sell_by: 'EACH', vat_code: 'ZER', price: '22.00' };

test('a cashier cannot add, edit, hide, bring back or reorder products', async () => {
  const { db, base, bread, stop } = await startApp();
  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const vatOf = () => db.prepare('SELECT vat_code FROM products WHERE id = ?').get(bread).vat_code;
    const activeOf = () => db.prepare('SELECT active FROM products WHERE id = ?').get(bread).active;

    for (const path of ['/products/new', `/products/${bread}/edit`, '/products/tiles']) {
      assert.equal((await get(base, path, cookie)).status, 403, path);
    }

    const create = await post(base, '/products', NEW_PRODUCT, cookie);
    assert.equal(create.status, 403);
    assert.match(await create.text(), /Only a manager or the owner can change products/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Samp 1kg'").get().n, 0);

    const edit = await post(base, `/products/${bread}`, { name: 'Brown bread', vat_code: 'STD', price: '17.50' }, cookie);
    assert.equal(edit.status, 403);
    assert.equal(vatOf(), 'ZER', 'a VAT code is what SARS sees on every later sale');

    assert.equal((await post(base, `/products/${bread}/deactivate`, {}, cookie)).status, 403);
    assert.equal(activeOf(), 1);

    deactivateProduct(db, bread);
    assert.equal((await post(base, `/products/${bread}/reactivate`, {}, cookie)).status, 403);
    assert.equal(activeOf(), 0);

    assert.equal((await post(base, '/products/tiles', { [`order_${bread}`]: '1' }, cookie)).status, 403);
    assert.equal(db.prepare('SELECT tile_order FROM products WHERE id = ?').get(bread).tile_order, null);
  } finally {
    await stop();
  }
});

test('the products list offers a cashier only what they may do', async () => {
  const { base, stop } = await startApp();
  try {
    const html = await (await get(base, '/products', await signIn(base, 'Suraya', '1111'))).text();
    assert.ok(html.includes('Brown bread'), 'the list is still readable');
    assert.equal(html.includes('href="/products/new"'), false);
    assert.equal(html.includes('/edit"'), false);
    assert.equal(html.includes('/deactivate"'), false);
  } finally {
    await stop();
  }
});

test('a cashier still adds an unknown barcode through quick-add', async () => {
  const { db, base, stop } = await startApp();
  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const added = await post(base, '/products/quick-add', { barcode: '6009999999999', name: 'Samp 1kg', vat_code: 'ZER', price: '22.00', return: 'till' }, cookie);
    assert.equal(added.status, 302);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Samp 1kg'").get().n, 1);
  } finally {
    await stop();
  }
});

test('a manager adds, edits, hides and brings back products', async () => {
  const { db, base, bread, stop } = await startApp();
  try {
    const cookie = await signIn(base, 'Nomsa', '2648');
    assert.equal((await post(base, '/products', NEW_PRODUCT, cookie)).status, 302);
    assert.equal((await post(base, `/products/${bread}`, { name: 'Brown bread 700g', vat_code: 'ZER', price: '17.50' }, cookie)).status, 302);
    assert.equal((await post(base, `/products/${bread}/deactivate`, {}, cookie)).status, 302);
    assert.equal((await post(base, `/products/${bread}/reactivate`, {}, cookie)).status, 302);
    assert.equal((await get(base, '/products/tiles', cookie)).status, 200);

    const row = db.prepare('SELECT name, active FROM products WHERE id = ?').get(bread);
    assert.deepEqual({ ...row }, { name: 'Brown bread 700g', active: 1 });
    const list = await (await get(base, '/products', cookie)).text();
    assert.ok(list.includes('href="/products/new"'));
  } finally {
    await stop();
  }
});
