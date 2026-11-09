import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { priceHistory } from '../src/lib/prices.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  const owner = createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  const bread = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });
  addBarcode(db, bread, '6001111111111');
  return { db, cashier, manager, owner, bread };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const breadForm = (fields = {}) => ({
  name: 'Brown bread',
  sell_by: 'EACH',
  vat_code: 'ZER',
  price: '17.50',
  cost: '0',
  ...fields,
});

const priceOf = (db, id) => db.prepare('SELECT price_cents FROM products WHERE id = ?').get(id).price_cents;

// The dedicated prices screen already records who moved a shelf price. The
// product form did not, and a cashier could walk through it. A change that
// nobody can later explain is the same as no record at all.

test('a cashier cannot change a shelf price on the product form', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(base, `/products/${bread}`, breadForm({ price: '20.00' }), cookie);

    assert.equal(response.status, 403);
    assert.match(await response.text(), /Only a manager or the owner can change products/);
    assert.equal(priceOf(db, bread), 1750, 'the catalogue is untouched');
    assert.equal(priceHistory(db, bread).length, 0, 'and nothing is recorded as a change');
  } finally {
    await stopApp(server, db);
  }
});

test('a cashier cannot rename a product either; that is a manager edit now', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(
      base,
      `/products/${bread}`,
      breadForm({ name: 'Brown bread (yesterday)' }),
      cookie
    );

    assert.equal(response.status, 403);
    assert.equal(db.prepare('SELECT name FROM products WHERE id = ?').get(bread).name, 'Brown bread');
    assert.equal(priceOf(db, bread), 1750);
    assert.equal(priceHistory(db, bread).length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager changing the price on the product form is recorded', async () => {
  const { db, bread, manager } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Mo', '9999');
    const response = await post(base, `/products/${bread}`, breadForm({ price: '20.00' }), cookie);

    assert.equal(response.status, 302);
    assert.equal(priceOf(db, bread), 2000);

    const [row] = priceHistory(db, bread);
    assert.equal(row.old_price_cents, 1750);
    assert.equal(row.new_price_cents, 2000);
    assert.equal(row.user_id, manager);
  } finally {
    await stopApp(server, db);
  }
});

test('an owner changing the price on the product form is recorded the same way', async () => {
  const { db, bread, owner } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    await post(base, `/products/${bread}`, breadForm({ price: '19.50' }), cookie);

    assert.equal(priceOf(db, bread), 1950);
    assert.equal(priceHistory(db, bread)[0].user_id, owner);
  } finally {
    await stopApp(server, db);
  }
});

// A missed scan has to become a product or the queue stops. Setting the first
// price is not a change: there is no old price to record against.
test('a cashier can still set the price when adding a product at the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const response = await post(
      base,
      '/products/quick-add',
      { barcode: '6002222222222', name: 'Maize 2.5kg', vat_code: 'ZER', price: '42.00', return: 'till' },
      cookie
    );

    assert.equal(response.status, 302);
    const row = db.prepare("SELECT price_cents FROM products WHERE name = 'Maize 2.5kg'").get();
    assert.equal(row.price_cents, 4200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});
