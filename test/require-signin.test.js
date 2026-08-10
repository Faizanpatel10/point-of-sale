import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = {
    id: createProduct(db, {
      name: 'Brown bread',
      sell_by: 'EACH',
      vat_code: 'ZER',
      price_cents: 1750,
    }),
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  };
  addBarcode(db, bread.id, '6001111111111');
  return { db, userId, bread };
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

const post = (base, path, fields = {}, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base) {
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

// Anyone on the shop wifi who can reach the till PC must not be able to
// rewrite the catalogue or read every past sale. Credit and prices already
// turn anonymous visitors away; products and sales must do the same.

test('GET /products without a session sends the visitor to sign in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/products`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});

test('POST /products without a session creates nothing', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await post(base, '/products', {
      name: 'Hijacked',
      sell_by: 'EACH',
      vat_code: 'STD',
      price: '9.99',
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Hijacked'").get().n,
      0
    );
  } finally {
    await stopApp(server, db);
  }
});

test('a signed-in cashier can still open the product list', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const response = await fetch(`${base}/products`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Brown bread/);
  } finally {
    await stopApp(server, db);
  }
});

test('GET /sales without a session sends the visitor to sign in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/sales`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});

test('GET /sales/:id/receipt without a session sends the visitor to sign in', async () => {
  const fixture = shop();
  const saleId = completeSale(fixture.db, {
    cart: addLine([], fixture.bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    adjustments: [],
    userId: fixture.userId,
  });
  const { server, base } = await startApp(fixture.db);

  try {
    const response = await fetch(`${base}/sales/${saleId}/receipt`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, fixture.db);
  }
});
