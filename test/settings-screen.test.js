import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { getSetting } from '../src/lib/settings.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Ayesha', pin: '1234', role: 'owner' });
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return db;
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

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const SHOP_DETAILS = {
  shop_name: 'Mad Mo Spaza',
  shop_address: '12 Main Rd, Azaadville',
  vat_number: '4123456789',
  receipt_paper_mm: '80',
};

test('the owner can open the settings screen', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const response = await fetch(`${base}/settings`, { headers: { cookie } });
    const html = await response.text();

    assert.equal(response.status, 200);
    for (const field of ['shop_name', 'shop_address', 'receipt_paper_mm']) {
      assert.match(html, new RegExp(`name="${field}"`), `${field} is on the form`);
    }
    assert.doesNotMatch(html, /vat_number|VAT/);
    assert.match(html, /58/);
    assert.match(html, /80/);
  } finally {
    await stopApp(server, db);
  }
});

test('a manager and a cashier are both turned away', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    // The shop name is what a receipt is built from. Changing it is an
    // owner's decision, not a shift decision.
    for (const [name, pin] of [['Mo', '9999'], ['Suraya', '1111']]) {
      const cookie = await signIn(base, name, pin);
      assert.equal((await fetch(`${base}/settings`, { headers: { cookie } })).status, 403, name);
      assert.equal((await post(base, '/settings', SHOP_DETAILS, cookie)).status, 403, name);
    }

    assert.equal(getSetting(db, 'shop_name'), null, 'nothing was saved');
  } finally {
    await stopApp(server, db);
  }
});

test('a signed-out visitor is sent to sign in, not shown the settings', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/settings`, { redirect: 'manual' });

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
    assert.equal((await post(base, '/settings', SHOP_DETAILS)).status, 302);
    assert.equal(getSetting(db, 'shop_name'), null);
  } finally {
    await stopApp(server, db);
  }
});

test('the owner saves the shop details and they come back on the form', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const saved = await post(base, '/settings', SHOP_DETAILS, cookie);

    assert.equal(saved.status, 302);
    assert.equal(getSetting(db, 'shop_name'), 'Mad Mo Spaza');
    assert.equal(getSetting(db, 'shop_address'), '12 Main Rd, Azaadville');
    assert.equal(getSetting(db, 'vat_number'), null, 'a posted VAT number is not saved');
    assert.equal(getSetting(db, 'receipt_paper_mm'), '80');

    const html = await (await fetch(`${base}/settings`, { headers: { cookie } })).text();
    assert.match(html, /value="Mad Mo Spaza"/);
    assert.doesNotMatch(html, /4123456789|VAT/);
    assert.match(html, /value="80"\s+selected/, 'the chosen roll is the one shown');
  } finally {
    await stopApp(server, db);
  }
});

test('an unrecognised paper width is refused rather than stored', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    const response = await post(base, '/settings', { ...SHOP_DETAILS, receipt_paper_mm: '110' }, cookie);

    assert.equal(response.status, 400);
    // A width nothing can print would silently cut every total off the edge.
    assert.equal(getSetting(db, 'receipt_paper_mm'), null);
    assert.equal(getSetting(db, 'shop_name'), null, 'and the rest of the form was not saved either');
  } finally {
    await stopApp(server, db);
  }
});

test('saving the shop details leaves the adjustment threshold alone', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    await post(base, '/settings', SHOP_DETAILS, cookie);

    assert.equal(getSetting(db, 'adjustment_threshold_cents'), '2000');
  } finally {
    await stopApp(server, db);
  }
});

test('what the owner saves is what the receipt prints', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '1234');
    await post(base, '/settings', SHOP_DETAILS, cookie);

    // Sell something so there is a receipt to look at.
    const { createProduct } = await import('../src/lib/products.js');
    const { addLine } = await import('../src/lib/cart.js');
    const { completeSale } = await import('../src/lib/sales.js');
    const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
    bread.id = createProduct(db, bread);
    const userId = db.prepare("SELECT id FROM users WHERE name = 'Ayesha'").get().id;
    const saleId = completeSale(db, {
      cart: addLine([], bread, 1),
      payments: [{ method: 'CASH', amount_cents: 1750 }],
      adjustments: [],
      userId,
    });

    const receipt = await (await fetch(`${base}/sales/${saleId}/receipt`, { headers: { cookie } })).text();

    assert.match(receipt, /Mad Mo Spaza/);
    assert.match(receipt, /12 Main Rd, Azaadville/);
    assert.doesNotMatch(receipt, /VAT/, 'a payment receipt shows no VAT');
    const totalLine = receipt.split('\n').find((line) => line.includes('TOTAL'));
    assert.equal(totalLine.trim().length, 48, 'and it printed at 80mm width');
  } finally {
    await stopApp(server, db);
  }
});
