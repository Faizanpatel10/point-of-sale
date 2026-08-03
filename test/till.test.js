import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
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

  const tomatoes = createProduct(db, {
    name: 'Tomatoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3875,
  });

  return { db, bread, tomatoes };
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

const post = (base, path, fields) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

test('GET /till opens with an empty cart and a zero total', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/till`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /R0\.00/, 'the running total starts at zero');
  } finally {
    await stopApp(server, db);
  }
});

test('the barcode box is focused the moment the till opens', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await (await fetch(`${base}/till`)).text();

    // A scanner is a keyboard. If focus is anywhere else the scan is typed
    // into nothing and the item silently does not join the sale.
    assert.match(html, /name="barcode"[^>]*autofocus|autofocus[^>]*name="barcode"/);
  } finally {
    await stopApp(server, db);
  }
});

test('scanning a known barcode puts the product in the cart', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const scan = await post(base, '/till/scan', { barcode: '6001111111111' });
    assert.equal(scan.status, 302);

    const html = await (await fetch(`${base}/till`)).text();
    assert.match(html, /Brown bread/);
    assert.match(html, /R17\.50/, 'and the total is the price of one loaf');
  } finally {
    await stopApp(server, db);
  }
});

test('scanning the same barcode twice makes one line of two', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/scan', { barcode: '6001111111111' });
    await post(base, '/till/scan', { barcode: '6001111111111' });

    const html = await (await fetch(`${base}/till`)).text();
    assert.match(html, /R35\.00/, 'two loaves');
    assert.equal(html.match(/Brown bread/g).length, 1, 'shown on a single line');
  } finally {
    await stopApp(server, db);
  }
});

test('an unknown barcode sends the cashier to quick-add, carrying the code', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const scan = await post(base, '/till/scan', { barcode: '6009999999999' });

    assert.equal(scan.status, 302);
    const destination = scan.headers.get('location');
    assert.match(destination, /^\/products\/quick-add\?/);
    assert.match(destination, /barcode=6009999999999/, 'the cashier does not retype it');
    assert.match(destination, /return=till/, 'and the till knows to expect them back');
  } finally {
    await stopApp(server, db);
  }
});

test('quick-adding from the till returns to the cart with the item in it', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/scan', { barcode: '6009999999999' });

    const saved = await post(base, '/products/quick-add', {
      barcode: '6009999999999',
      name: 'Chips',
      vat_code: 'STD',
      price: '12.50',
      cost: '0',
      return: 'till',
    });
    assert.equal(saved.status, 302);
    // Named explicitly: the product list also shows "Chips" and "R12.50", so
    // asserting only on those would pass while landing on the wrong screen.
    assert.match(saved.headers.get('location'), /^\/till/, 'back to the till, not the catalogue');

    // Follow the redirect chain the browser would.
    const back = await fetch(`${base}${saved.headers.get('location')}`, { redirect: 'follow' });
    const html = await back.text();

    assert.match(html, /name="barcode"[^>]*autofocus/, 'this is the till screen');
    assert.match(html, /Chips/, 'the new product is in the cart');
    assert.match(html, /R12\.50/, 'and counted in the total');
  } finally {
    await stopApp(server, db);
  }
});

test('quick-add from the products screen still ends on the product list', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const saved = await post(base, '/products/quick-add', {
      barcode: '6008888888888',
      name: 'Airtime',
      vat_code: 'STD',
      price: '5.00',
      cost: '0',
    });

    assert.equal(saved.headers.get('location'), '/products', 'unchanged when not from the till');
  } finally {
    await stopApp(server, db);
  }
});

test('two tills do not share a cart', async () => {
  // Each running app keeps its own. Without this, tests would leak into each
  // other and so would two shops running the same build.
  const first = shop();
  const second = shop();
  const one = await startApp(first.db);
  const two = await startApp(second.db);

  try {
    await post(one.base, '/till/scan', { barcode: '6001111111111' });

    const otherTill = await (await fetch(`${two.base}/till`)).text();
    assert.doesNotMatch(otherTill, /Brown bread/);
    assert.match(otherTill, /R0\.00/);
  } finally {
    await stopApp(one.server, first.db);
    await stopApp(two.server, second.db);
  }
});
