import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

async function bigSale(run) {
  const db = openDatabase(':memory:');
  migrate(db, join(import.meta.dirname, '..', 'migrations'));
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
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

const DETAILS = { invoice_name: 'Sipho Dlamini', invoice_address: '12 Main Road, Umlazi', invoice_vat_number: '4123456789' };

test('over R5,000 the till asks for the customer details instead of payment', () =>
  bigSale(async ({ till }) => {
    const page = await till();
    assert.match(page, /id="invoice-form"/);
    assert.match(page, /name="invoice_name"/);
    assert.match(page, /name="invoice_address"/);
    assert.match(page, /name="invoice_vat_number"/);
    assert.doesNotMatch(page, /value="CASH"/, 'no pay buttons until the details are in');
  }));

test('paying a sale over R5,000 with no customer details is refused and nothing is recorded', () =>
  bigSale(async ({ post, sales }) => {
    const response = await post('/till/pay', { method: 'CASH', amount: '5000.05' });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /customer/i);
    assert.deepEqual(sales(), []);
  }));

test('a name with no address is not enough', () =>
  bigSale(async ({ post, till }) => {
    const response = await post('/till/invoice', { invoice_name: 'Sipho Dlamini', invoice_address: '  ' });
    assert.equal(response.status, 400);
    assert.match(await till(), /id="invoice-form"/);
  }));

test('with the details in, the sale is paid and the invoice details are on it', () =>
  bigSale(async ({ post, till, sales }) => {
    await post('/till/invoice', DETAILS);
    const page = await till();
    assert.match(page, /Sipho Dlamini/, 'the cashier sees who the invoice is for');
    assert.match(page, /value="CASH"/);

    await post('/till/pay', { method: 'CASH', amount: '5000.05' });
    assert.deepEqual(sales(), [DETAILS]);
  }));

test('a held big sale keeps its customer details when recalled', () =>
  bigSale(async ({ post, sales }) => {
    await post('/till/invoice', DETAILS);
    await post('/till/hold', {});
    await post('/till/recall/1', {});
    await post('/till/pay', { method: 'CASH', amount: '5000.05' });
    assert.deepEqual(sales(), [DETAILS]);
  }));
