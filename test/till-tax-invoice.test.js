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

async function bigSale(run) {
  const db = openDatabase(':memory:');
  migrate(db, join(import.meta.dirname, '..', 'migrations'));
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const freezer = createProduct(db, { name: 'Chest freezer', sell_by: 'EACH', vat_code: 'STD', price_cents: 500001 });
  addBarcode(db, freezer, '6003333333333');
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, fields, cookie) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  const cookie = ((await post('/login', { name: 'Suraya', pin: '1111' }, '')).headers.get('set-cookie') ?? '').split(';')[0];
  const till = async () => (await fetch(`${base}/till`, { headers: { cookie } })).text();
  const sales = () => db.prepare('SELECT invoice_name, invoice_address, invoice_vat_number FROM sales').all().map((row) => ({ ...row }));

  try {
    await post('/till/enter', { entry: '6003333333333' }, cookie);
    await run({ post: (path, fields) => post(path, fields, cookie), till, sales });
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
}

const NO_BUYER = { invoice_name: null, invoice_address: null, invoice_vat_number: null };

test('over R5,000 the till takes payment and does not ask for a tax invoice', () =>
  bigSale(async ({ till }) => {
    const page = await till();
    assert.doesNotMatch(page, /invoice-form|invoice_vat|VAT|Tax invoice/i);
    assert.match(page, /value="CASH"/);
  }));

test('paying a sale over R5,000 records it with no customer details', () =>
  bigSale(async ({ post, sales }) => {
    await post('/till/pay', { method: 'CASH', amount: '5000.05' });
    assert.deepEqual(sales(), [NO_BUYER]);
  }));

test('a held sale over R5,000 is paid with no customer details when recalled', () =>
  bigSale(async ({ post, sales }) => {
    await post('/till/hold', {});
    await post('/till/recall/1', {});
    await post('/till/pay', { method: 'CASH', amount: '5000.05' });
    assert.deepEqual(sales(), [NO_BUYER]);
  }));
