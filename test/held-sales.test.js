import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { addLine } from '../src/lib/cart.js';
import { holdSale, listHeld, takeHeld } from '../src/lib/held.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const BREAD = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  BREAD.id = createProduct(db, BREAD);
  addBarcode(db, BREAD.id, '6001111111111');
  return { db, cashier };
}

test('a held sale is still there after the till process is gone', () => {
  const { db, cashier } = shop();
  const cart = addLine([], BREAD, 1);

  const id = holdSale(db, {
    cart,
    payments: [],
    adjustments: [],
    tenderedCents: 0,
    userId: cashier,
  });

  assert.equal(listHeld(db).length, 1);
  assert.equal(listHeld(db)[0].cart[0].description, 'Brown bread');
  assert.equal(listHeld(db)[0].cart[0].line_total_cents, 1750);

  const taken = takeHeld(db, id);
  assert.equal(taken.cart[0].description, 'Brown bread');
  assert.equal(listHeld(db).length, 0);
  db.close();
});

const damage = (db, cashier) =>
  db
    .prepare('INSERT INTO held_sales (held_at, user_id, payload) VALUES (?, ?, ?)')
    .run(new Date().toISOString(), cashier, '{"cart": [cut off').lastInsertRowid;

test('a held sale that cannot be read is listed as damaged, not thrown', () => {
  const { db, cashier } = shop();
  const id = damage(db, cashier);
  holdSale(db, { cart: addLine([], BREAD, 1), payments: [], adjustments: [], tenderedCents: 0, userId: cashier });

  const held = listHeld(db);
  assert.equal(held.length, 2);
  assert.deepEqual(held[0], { id, damaged: true, payload: '{"cart": [cut off' });
  assert.equal(held[1].cart[0].description, 'Brown bread');
  db.close();
});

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

async function stopServer(server) {
  server.close();
  await once(server, 'close');
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('holding, restarting the till, and recalling still brings the sale back', async () => {
  const { db } = shop();
  const first = await startApp(db);

  try {
    await post(first.base, '/till/enter', { entry: '6001111111111' }, first.cookie);
    await post(first.base, '/till/hold', {}, first.cookie);
  } finally {
    await stopServer(first.server);
  }

  const second = await startApp(db);
  try {
    const more = await (await fetch(`${second.base}/till/more`, { headers: { cookie: second.cookie } })).text();
    assert.match(more, /Brown bread/, 'the parked customer is still on More');
    assert.match(more, /\/till\/recall\/1"/);

    await post(second.base, '/till/recall/1', {}, second.cookie);
    const till = await (await fetch(`${second.base}/till`, { headers: { cookie: second.cookie } })).text();
    assert.match(till, /Brown bread/);
    assert.match(till, /id="total"[\s\S]{0,80}?R17\.50/);
  } finally {
    second.server.close();
    await once(second.server, 'close');
    db.close();
  }
});

test('a recall button brings back its own customer even after the list has moved', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db);
  const more = async () => (await fetch(`${base}/till/more`, { headers: { cookie } })).text();
  const recallLinks = (html) => [...html.matchAll(/\/till\/recall\/\d+/g)].map((match) => match[0]);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/hold', {}, cookie);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/hold', {}, cookie);

    const [firstCustomer, secondCustomer] = recallLinks(await more());
    await post(base, firstCustomer, {}, cookie);
    await post(base, '/till/hold', {}, cookie);

    await post(base, secondCustomer, {}, cookie);
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    assert.match(till, /id="total"[\s\S]{0,80}?R35\.00/, 'the two-loaf customer, not the one-loaf one');
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('a damaged held sale is shown as damaged, kept, and never recalled', async () => {
  const { db, cashier } = shop();
  const id = damage(db, cashier);
  const { server, base, cookie } = await startApp(db);

  try {
    const moreResponse = await fetch(`${base}/till/more`, { headers: { cookie } });
    assert.equal(moreResponse.status, 200);
    const more = await moreResponse.text();
    assert.ok(more.includes(`Held sale ${id} cannot be read`), 'the damaged one is named on More');
    assert.ok(more.includes('{&#34;cart&#34;: [cut off'), 'with what was written, so it can be rung up again');

    const refused = await post(base, `/till/recall/${id}`, {}, cookie);
    assert.equal(refused.status, 400);
    assert.ok((await refused.text()).includes(`Held sale ${id} cannot be read`));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM held_sales').get().n, 1, 'and it is not thrown away');
  } finally {
    await stopServer(server);
    db.close();
  }
});
