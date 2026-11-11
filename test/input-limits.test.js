import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { parseRands } from '../src/lib/money.js';
import { parseWeight, weightLineTotal } from '../src/lib/weight.js';
import { stockLevel, receiveStock, countStock, writeOffWaste, setReorderLevel } from '../src/lib/stock.js';
import { isRefusal } from '../src/lib/refusal.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// Every money figure is a JavaScript number, which is only exact up to
// 9,007,199,254,740,991. The largest price times the largest quantity must
// stay under that, or a line total silently stops being a whole number.
test('rands are read up to R9,999,999.99 and no further', () => {
  assert.equal(parseRands('9999999.99'), 999999999);
  assert.equal(parseRands('R9999999'), 999999900);
  assert.throws(() => parseRands('10000000'), (error) => isRefusal(error, 'BAD_AMOUNT'));
  assert.throws(() => parseRands('99999999999999999999'), (error) => isRefusal(error, 'BAD_AMOUNT'));
});

test('weights are read up to 9999.999 kg and no further', () => {
  assert.equal(parseWeight('9999.999'), 9999999);
  assert.throws(() => parseWeight('10000'), (error) => isRefusal(error, 'BAD_QTY'));
  assert.throws(() => parseWeight('99999999999999999999'), (error) => isRefusal(error, 'BAD_QTY'));
});

test('a weighed line too large to price exactly is refused, not rounded', () => {
  assert.equal(weightLineTotal(999999999, 999999), 999998999000);
  assert.throws(() => weightLineTotal(999999999, 9999999), (error) => isRefusal(error, 'BAD_QTY'));
});

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const nomsa = createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  return { db, bread, nomsa };
}

test('the stock book refuses a quantity it could not store exactly', () => {
  const { db, bread, nomsa } = shop();
  const huge = Number.MAX_SAFE_INTEGER + 1;

  for (const record of [
    () => receiveStock(db, { productId: bread, qty: huge, userId: nomsa }),
    () => writeOffWaste(db, { productId: bread, qty: huge, reason: 'Dropped', userId: nomsa }),
    () => countStock(db, { productId: bread, counted: huge, reason: 'Count', userId: nomsa }),
    () => setReorderLevel(db, { productId: bread, level: huge }),
  ]) {
    assert.throws(record, (error) => isRefusal(error, 'INVALID'));
  }
  assert.equal(stockLevel(db, bread), 0);
  db.close();
});

async function startApp(db, name, pin) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await post(base, '/login', { name, pin }, '');
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  return { server, base, cookie };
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

const tillTotal = async (base, cookie) => {
  const html = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
  const at = html.indexOf('id="total"');
  return html.slice(at, at + 120);
};

test('an open price beyond R9,999,999.99 is refused at the till, not rung up', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    const response = await post(base, '/till/enter', { entry: '123456789.50' }, cookie);
    assert.equal(response.status, 400);
    assert.ok((await tillTotal(base, cookie)).includes('R0.00'), 'nothing was added');
  } finally {
    await stopApp(server, db);
  }
});

test('a line quantity of seven digits leaves the line as it was', async () => {
  const { db } = shop();
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    await post(base, '/till/enter', { entry: '6001111111111' }, cookie);
    await post(base, '/till/line/0', { qty: '99999999999999999999' }, cookie);
    await post(base, '/till/line/0', { qty: '1000000' }, cookie);
    assert.ok((await tillTotal(base, cookie)).includes('R17.50'), 'still one loaf');
  } finally {
    await stopApp(server, db);
  }
});

test('repricing a heavy weighed line past what can be priced exactly is refused, not a crash', async () => {
  const { db } = shop();
  const sacks = createProduct(db, { name: 'Maize sacks', sell_by: 'WEIGHT', vat_code: 'ZER', price_cents: 100 });
  const { server, base, cookie } = await startApp(db, 'Suraya', '1111');

  try {
    await post(base, '/till/add', { product_id: String(sacks), weight: '9999.999' }, cookie);
    const before = await tillTotal(base, cookie);
    const response = await post(base, '/till/line/0/price', { price: '9999999.99' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(await tillTotal(base, cookie), before, 'the line is as it was');
  } finally {
    await stopApp(server, db);
  }
});

test('a stock quantity of seven digits is refused', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    const response = await post(base, `/stock/${bread}`, { kind: 'receive', qty: '1000000' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(stockLevel(db, bread), 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a tile position beyond 9999 is refused', async () => {
  const { db, bread } = shop();
  const { server, base, cookie } = await startApp(db, 'Nomsa', '2222');

  try {
    const response = await post(base, '/products/tiles', { [`order_${bread}`]: '99999999999999999999' }, cookie);
    assert.equal(response.status, 400);
    assert.equal(db.prepare('SELECT tile_order FROM products WHERE id = ?').get(bread).tile_order, null);
  } finally {
    await stopApp(server, db);
  }
});
