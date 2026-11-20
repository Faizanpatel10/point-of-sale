import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const bread = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1750,
  });
  addBarcode(db, bread, '6001111111111');
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  return { db, bread };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('a database error while taking payment keeps the sale on the till', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    db.exec(`
      CREATE TRIGGER refuse_sales BEFORE INSERT ON sales
      BEGIN
        SELECT RAISE(ABORT, 'disk I/O error');
      END
    `);

    const paid = await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);
    const html = await paid.text();

    assert.notEqual(paid.status, 302, 'the sale must not look completed');
    assert.match(html, /Brown bread/);
    assert.match(html, /id="total"[\s\S]{0,80}?R17\.50/);
    assert.match(html, /Could not record the sale/);
    assert.equal(html.includes('SqliteError'), false, 'the cashier must not see a crash screen');
    assert.equal(html.includes('at completeSale'), false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    db.exec('DROP TRIGGER refuse_sales');
    const retry = await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);
    assert.equal(retry.status, 302);
    assert.equal(db.prepare('SELECT total_cents FROM sales').get().total_cents, 1750);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

// The cashier sees a sentence. The console has to keep the whole error, stack
// included, or a disk fault during trading cannot be traced afterwards.
test('a failed payment and a broken page both log the full error, not just its message', async (t) => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  const logged = t.mock.method(console, 'error', () => {});

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    db.exec(`CREATE TRIGGER refuse_sales BEFORE INSERT ON sales BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    db.pragma('foreign_keys = OFF');
    db.exec('DROP TABLE products');
    await fetch(`${base}/products`, { headers: { cookie } });

    const errors = logged.mock.calls.map((call) => call.arguments[0]);
    assert.equal(errors.length, 2);
    for (const error of errors) {
      assert.ok(error instanceof Error, `logged ${typeof error}, not the error itself`);
      assert.match(error.stack, /\n\s+at /);
    }
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

test('a broken products page is a sentence, not a stack, and the till still answers', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    db.pragma('foreign_keys = OFF');
    db.exec('DROP TABLE categories');

    const products = await fetch(`${base}/products`, { headers: { cookie } });
    const html = await products.text();
    assert.equal(products.status, 500);
    assert.match(html, /Something went wrong/);
    assert.equal(html.includes('SqliteError'), false);
    assert.match(html, /href="\/till"/);

    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    assert.match(till, /Brown bread/);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});
