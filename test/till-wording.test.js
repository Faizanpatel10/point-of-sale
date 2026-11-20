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

async function startApp() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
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
  const post = (path, fields = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  const page = async (path = '/till') => (await fetch(`${base}${path}`, { headers: { cookie } })).text();
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
  };
  return { post, page, stop };
}

test('the till labels its box and total; how to use them is on More, not on the till', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: '6001111111111' });
    const html = await page();
    assert.ok(html.includes('placeholder="Scan"'));
    assert.ok(html.includes('class="total-label">Total<'));
    assert.equal(html.includes('Scan a barcode, type a price'), false, 'the till carries no how-to');

    const more = await page('/till/more');
    assert.ok(more.includes('<h2>How the till works</h2>'));
    assert.ok(more.includes('Scan a barcode, type a price like 45, or type part of a name.'));
    assert.ok(more.includes('Type how much the customer handed you, e.g. 100 for R100.'));
    assert.ok(more.includes('Count the cash before you press Exact'));
  } finally {
    await stop();
  }
});

test('search results say they are a search', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: 'bread' });
    const html = await page('/till?q=bread');
    assert.ok(html.includes('class="results-label">Search: bread<'));
  } finally {
    await stop();
  }
});

test('Exact fills in the cash due, rounded to 5c', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: '17.52' });
    const html = await page();
    assert.ok(html.includes('id="exact-amount"'));
    assert.ok(html.includes('data-amount="17.50"'));
    assert.ok(html.includes('>Exact<'));
  } finally {
    await stop();
  }
});

test('an adjustment already on the sale is listed on the till', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: '6001111111111' });
    await post('/till/adjust', { type: 'ROUNDING', amount: '0.50' });
    const html = await page();
    assert.ok(html.includes('class="adjustments-label">Adjustments<'));
    assert.ok(html.includes('Round down') && html.includes('-R0.50'));
  } finally {
    await stop();
  }
});

test('after a cash sale the till shows what was tendered beside the change', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: '6001111111111' });
    await post('/till/pay', { method: 'CASH', amount: '100' });
    const html = await page();
    assert.ok(html.includes('id="tendered">Tendered R100.00<'));
    assert.ok(html.includes('id="change" aria-label="Change">R82.50<'));
  } finally {
    await stop();
  }
});

test('More names the held list and the other way to pay', async () => {
  const { post, page, stop } = await startApp();
  try {
    await post('/till/enter', { entry: '6001111111111' });
    await post('/till/hold');
    const html = await page('/till/more');
    assert.ok(html.includes('<h3>Held sales</h3>'));
    assert.ok(html.includes('<h2>Other: EFT</h2>'));
  } finally {
    await stop();
  }
});
