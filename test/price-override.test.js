import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { addLine, changePrice } from '../src/lib/cart.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

const BREAD = { id: 1, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
const TOMATOES = { id: 2, name: 'Tomatoes', sell_by: 'WEIGHT', vat_code: 'ZER', price_cents: 3875 };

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

// The till turns away anyone without a session, so every request below needs
// one. Held here so the helpers can default to it.
let signedIn = '';

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  signedIn = await signIn(base);
  return { server, base };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields = {}, cookie = signedIn) =>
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

const till = async (base) => (await fetch(`${base}/till`, { headers: { cookie: signedIn } })).text();

test('sale_items can record an override and what the price would have been', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);

  const columns = db.pragma('table_info(sale_items)').map((column) => column.name);
  assert.ok(columns.includes('original_unit_price_cents'));
  assert.ok(columns.includes('price_overridden'));

  const overridden = db.pragma('table_info(sale_items)').find((c) => c.name === 'price_overridden');
  assert.equal(overridden.dflt_value, '0', 'an ordinary line is not an override');
  db.close();
});

test('changePrice reprices the line and remembers the original', () => {
  const cart = changePrice(addLine([], BREAD, 2), 0, 1500);

  assert.equal(cart[0].unit_price_cents, 1500);
  assert.equal(cart[0].line_total_cents, 3000, 'two at the new price');
  assert.equal(cart[0].original_unit_price_cents, 1750, 'what the catalogue said');
  assert.equal(cart[0].price_overridden, 1);
});

test('overriding twice still remembers the catalogue price, not the last guess', () => {
  const cart = changePrice(changePrice(addLine([], BREAD, 1), 0, 1500), 0, 1600);

  assert.equal(cart[0].unit_price_cents, 1600);
  assert.equal(cart[0].original_unit_price_cents, 1750);
});

test('a weighed line is repriced per kilogram', () => {
  const cart = changePrice(addLine([], TOMATOES, 1350), 0, 3000);

  assert.equal(cart[0].unit_price_cents, 3000);
  assert.equal(cart[0].line_total_cents, 4050, '1.35kg at R30.00 per kg');
  assert.equal(cart[0].original_unit_price_cents, 3875);
});

test('changePrice leaves the cart it was given alone', () => {
  const before = addLine([], BREAD, 1);
  changePrice(before, 0, 900);

  assert.equal(before[0].unit_price_cents, 1750);
  assert.equal(before[0].price_overridden, undefined);
});

test('the till reprices a scanned line without touching the catalogue', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    const response = await post(base, '/till/line/0/price', { price: '15.00' });

    assert.equal(response.status, 302);
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R15\.00/);
    assert.equal(
      db.prepare('SELECT price_cents FROM products WHERE id = ?').get(bread).price_cents,
      1750,
      'the shelf price is untouched'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('the override reaches the sale line, with the original beside it', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/line/0/price', { price: '15.00' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const line = db
      .prepare('SELECT unit_price_cents, original_unit_price_cents, price_overridden FROM sale_items')
      .get();
    assert.deepEqual(line, {
      unit_price_cents: 1500,
      original_unit_price_cents: 1750,
      price_overridden: 1,
    });
  } finally {
    await stopApp(server, db);
  }
});

test('an ordinary sale records no override', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const line = db
      .prepare('SELECT original_unit_price_cents, price_overridden FROM sale_items')
      .get();
    assert.deepEqual(line, { original_unit_price_cents: null, price_overridden: 0 });
  } finally {
    await stopApp(server, db);
  }
});

test('the receipt shows only what the customer paid', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/line/0/price', { price: '15.00' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const saleId = db.prepare('SELECT id FROM sales').get().id;
    const receipt = await (await fetch(`${base}/sales/${saleId}/receipt`, { headers: { cookie } })).text();

    assert.match(receipt, /R15\.00/, 'the price they paid');
    assert.doesNotMatch(receipt, /17\.50/, 'and no struck-through original');
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable or zero price leaves the line as it was', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    for (const price of ['abc', '0', '-5.00', '']) {
      await post(base, '/till/line/0/price', { price });
    }

    assert.match(await till(base), /id="total"[\s\S]{0,80}?R17\.50/, 'still the catalogue price');
  } finally {
    await stopApp(server, db);
  }
});
