import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { findOrCreateCustomer } from '../src/lib/credit.js';
import { createProduct } from '../src/lib/products.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// These screens catch the refusals they expect, like "that name is taken".
// They used to catch everything, so a failing disk was reported as a name
// problem and the person at the till was told to fix the wrong thing.
function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  createUser(db, { name: 'Suraya', pin: '1357', role: 'cashier' });
  const thandi = findOrCreateCustomer(db, { name: 'Thandi' });
  return { db, thandi };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Ayesha', pin: '4917' }),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const post = (path, fields) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  return { server, post };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const failWrites = (db, table, when) =>
  db.exec(`CREATE TRIGGER broken_disk BEFORE ${when} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);

async function assertRealFailure(response, misleading) {
  const html = await response.text();
  assert.equal(response.status, 500);
  assert.match(html, /Something went wrong/);
  assert.equal(html.includes(misleading), false, `must not claim: ${misleading}`);
}

test('a disk error adding a customer is not reported as a missing name', async () => {
  const { db } = shop();
  const { server, post } = await startApp(db);

  try {
    failWrites(db, 'customers', 'INSERT');
    await assertRealFailure(await post('/credit', { name: 'Bongani' }), 'needs a name');
  } finally {
    await stopApp(server, db);
  }
});

test('a disk error editing a customer is not reported as a name problem', async () => {
  const { db, thandi } = shop();
  const { server, post } = await startApp(db);

  try {
    failWrites(db, 'customers', 'UPDATE');
    await assertRealFailure(await post(`/credit/${thandi}/details`, { name: 'Thandi M' }), 'needs a name');
  } finally {
    await stopApp(server, db);
  }
});

test('a disk error removing a customer is not reported as money still owed', async () => {
  const { db, thandi } = shop();
  const { server, post } = await startApp(db);

  try {
    failWrites(db, 'customers', 'UPDATE');
    await assertRealFailure(await post(`/credit/${thandi}/delete`, { confirm: '1' }), 'still owes');
  } finally {
    await stopApp(server, db);
  }
});

test('a disk error adding a person is not reported as a name already in use', async () => {
  const { db } = shop();
  const { server, post } = await startApp(db);

  try {
    failWrites(db, 'users', 'INSERT');
    const response = await post('/users', { name: 'Nomsa', role: 'manager', pin: '2648', pin_again: '2648' });
    await assertRealFailure(response, 'already in use');
  } finally {
    await stopApp(server, db);
  }
});

// The data folder going read-only, as after a disk error. These forms show
// what the shop typed wrong as a 400; a write that cannot happen is not that.
const goReadOnly = (db) => db.pragma('query_only = ON');

test('a read-only disk while adding, editing or importing products is not shown as a typing mistake', async () => {
  const { db } = shop();
  const bread = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const { server, post } = await startApp(db);

  try {
    goReadOnly(db);
    const product = { name: 'Milk', sell_by: 'EACH', vat_code: 'ZER', price: '18.00' };
    await assertRealFailure(await post('/products', product), 'readonly');
    await assertRealFailure(await post(`/products/${bread}`, { ...product, name: 'Brown bread' }), 'readonly');
    await assertRealFailure(await post('/products/import', { csv: 'name,price,vat\nMilk,18.00,ZER' }), 'readonly');
  } finally {
    await stopApp(server, db);
  }
});

test('a read-only disk during a return is not shown as a typing mistake', async () => {
  const { db } = shop();
  const bread = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const ayesha = db.prepare("SELECT id FROM users WHERE name = 'Ayesha'").get().id;
  openShift(db, { userId: ayesha, openingFloatCents: 0 });
  const saleId = completeSale(db, {
    cart: addLine([], { id: bread, name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 }, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [],
    userId: ayesha,
  });
  const line = db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId);
  const { server, post } = await startApp(db);

  try {
    goReadOnly(db);
    const response = await post(`/sales/${saleId}/return`, {
      reason: 'Stale',
      manager_name: 'Ayesha',
      manager_pin: '4917',
      [`qty_${line.id}`]: '1',
    });
    await assertRealFailure(response, 'readonly');
  } finally {
    await stopApp(server, db);
  }
});

test('a read-only disk opening or closing a shift is not shown as a typing mistake', async () => {
  const { db } = shop();
  const { server, post } = await startApp(db);

  try {
    db.pragma('query_only = ON');
    await assertRealFailure(await post('/shift/open', { amount: '500.00' }), 'readonly');

    db.pragma('query_only = OFF');
    await post('/shift/open', { amount: '500.00' });
    goReadOnly(db);
    await assertRealFailure(await post('/shift/close', { amount: '500.00', card: '0' }), 'readonly');
  } finally {
    await stopApp(server, db);
  }
});

test('a read-only disk receiving stock is not shown as a typing mistake', async () => {
  const { db } = shop();
  const bread = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const { server, post } = await startApp(db);

  try {
    goReadOnly(db);
    await assertRealFailure(await post(`/stock/${bread}`, { kind: 'receive', qty: '5', reason: 'Delivery' }), 'readonly');
  } finally {
    await stopApp(server, db);
  }
});

test('a disk error changing a role or retiring someone is not reported as needing an owner', async () => {
  const { db } = shop();
  const suraya = db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id;
  const { server, post } = await startApp(db);

  try {
    failWrites(db, 'users', 'UPDATE');
    await assertRealFailure(await post(`/users/${suraya}/role`, { role: 'manager' }), 'at least one owner');
    await assertRealFailure(await post(`/users/${suraya}/retire`, {}), 'at least one owner');
  } finally {
    await stopApp(server, db);
  }
});
