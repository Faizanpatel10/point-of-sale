import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode, deactivateProduct } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);

  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  const milk = createProduct(db, { name: 'Milk 1L', sell_by: 'EACH', vat_code: 'ZER', price_cents: 2200 });
  addBarcode(db, milk, '6002222222222');

  // A product whose barcode is a short number that could equally be read as a
  // price. Barcode lookup has to win.
  const airtime = createProduct(db, { name: 'Airtime 29', sell_by: 'EACH', vat_code: 'STD', price_cents: 2900 });
  addBarcode(db, airtime, '29');

  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  return { db, bread, milk, airtime };
}

// The till turns away anyone without a session, so every request below carries
// this one unless it says otherwise.
let signedIn = '';

async function signIn(base) {
  const response = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  signedIn = await signIn(base);
  return { server, base, cookie: signedIn };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const enter = (base, value, cookie = signedIn) =>
  fetch(`${base}/till/enter`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams({ entry: value }),
    redirect: 'manual',
  });

const page = async (base, path = '/till', cookie = signedIn) =>
  (await fetch(`${base}${path}`, { headers: { cookie } })).text();

// Just the cart rows. The column header is literally the word "Item", so a
// whole-page search for it matches whether or not a line was added.
const cartRows = (html) => html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));

test('digits with no matching barcode ring up an Item at that many rands', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    // How most of this shop sells: weighed goods priced at the counter.
    const response = await enter(base, '45');
    assert.equal(response.status, 302);

    const html = await page(base);
    assert.match(html, /Item/, 'the line is described as an Item');
    assert.match(html, /R45\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('digits matching a barcode ring up that product at its catalogue price', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '6001111111111');

    const html = await page(base);
    assert.match(html, /Brown bread/);
    assert.match(html, /R17\.50/, 'the catalogue price, not the digits typed');
    assert.doesNotMatch(cartRows(html), /Item/, 'not an open-price line');
  } finally {
    await stopApp(server, db);
  }
});

test('a barcode wins over reading the same digits as a price', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    // "29" is both a plausible R29 and a real barcode. The catalogue decides.
    await enter(base, '29');

    const html = await page(base);
    assert.match(html, /Airtime 29/);
    assert.match(html, /R29\.00/, 'its catalogue price, which happens to match');
    assert.doesNotMatch(cartRows(html), /Item/, 'no open-price line was made');
  } finally {
    await stopApp(server, db);
  }
});

test('letters search the catalogue by name', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await enter(base, 'milk');

    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /\/till\?q=milk/);

    const html = await page(base, response.headers.get('location'));
    assert.match(html, /Milk 1L/);
    assert.doesNotMatch(html, /Brown bread/, 'only the matches');
  } finally {
    await stopApp(server, db);
  }
});

test('an open-price line can be typed with cents', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '12.50');

    assert.match(await page(base), /R12\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('two open-price lines are two lines, not one doubled', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '45');
    await enter(base, '20');

    // Prices are editable fields on the line now, so they read as values.
    const html = await page(base);
    assert.match(html, /value="45\.00"/);
    assert.match(html, /value="20\.00"/);
    assert.match(html, /id="total"[\s\S]{0,80}?R65\.00/, 'and they add up');
  } finally {
    await stopApp(server, db);
  }
});

test('an empty entry does nothing', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '   ');

    assert.match(await page(base), /id="total"[\s\S]{0,80}?R0\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('a zero or nonsense amount is not rung up as a free line', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '0');
    await enter(base, '0.00');

    const html = await page(base);
    assert.match(html, /id="total"[\s\S]{0,80}?R0\.00/, 'nothing was added');
    assert.doesNotMatch(cartRows(html), /Item/);
  } finally {
    await stopApp(server, db);
  }
});

test('the till has one input box, not a scan box and a search box', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await page(base);

    assert.match(html, /name="entry"/);
    assert.match(html, /id="entry-form"/);
    assert.match(html, /autofocus/, 'the cursor starts there and stays there');
    assert.doesNotMatch(html, /name="barcode"/, 'the separate scan box is gone');
    assert.doesNotMatch(html, /name="q"/, 'and so is the separate search box');
  } finally {
    await stopApp(server, db);
  }
});

test('an Item line sells without a stock movement', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
      redirect: 'manual',
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];

    await enter(base, '45');
    await fetch(`${base}/till/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ method: 'CASH', amount: '50.00' }),
      redirect: 'manual',
    });

    const line = db.prepare('SELECT product_id, description, vat_code, line_total_cents FROM sale_items').get();
    assert.deepEqual(line, {
      product_id: null,
      description: 'Item',
      vat_code: 'ZER',
      line_total_cents: 4500,
    });
    // Nothing identifiable left a shelf, so there is nothing to decrement.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a long unknown code is a missed scan, not a giant price', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    // Reading an EAN-13 as rands would ring up billions.
    const response = await enter(base, '6009999999999');

    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /\/products\/quick-add\?/);
    assert.match(await page(base), /id="total"[\s\S]{0,80}?R0\.00/, 'nothing was priced');
  } finally {
    await stopApp(server, db);
  }
});

test('a short number is a price even when nothing matches it', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '12345'); // five digits: still a price

    // Digits are whole rands, so this is R12345.00, not R123.45. Cents need
    // the point typed.
    assert.match(await page(base), /R12345\.00/, 'priced, not sent to quick-add');
  } finally {
    await stopApp(server, db);
  }
});

test('a line has a quantity field, not times buttons', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '6001111111111');

    const rows = cartRows(await page(base));
    assert.match(rows, /name="qty"/);
    assert.doesNotMatch(rows, /class="times"/);
    assert.doesNotMatch(rows, /×2/);
  } finally {
    await stopApp(server, db);
  }
});

test('setting the quantity field to three retotals the line', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '6001111111111'); // one loaf, R17.50

    await fetch(`${base}/till/line/0`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: signedIn },
      body: new URLSearchParams({ qty: '3' }),
      redirect: 'manual',
    });

    const html = await page(base);
    assert.match(html, /id="total"[\s\S]{0,80}?R52\.50/, 'three loaves, not four');
    assert.match(cartRows(html), /value="3"/, 'and the field shows three');
  } finally {
    await stopApp(server, db);
  }
});

test('a weighed line has no times buttons', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);
  const { createProduct } = await import('../src/lib/products.js');
  const tomatoes = createProduct(db, {
    name: 'Tomatoes',
    sell_by: 'WEIGHT',
    vat_code: 'ZER',
    price_cents: 3875,
  });

  try {
    await fetch(`${base}/till/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: signedIn },
      body: new URLSearchParams({ product_id: String(tomatoes), weight: '1.35' }),
      redirect: 'manual',
    });

    // Doubling grams is not what a cashier means by times-two, and the scale
    // already said what the weight is.
    assert.doesNotMatch(cartRows(await page(base)), /class="times"/);
  } finally {
    await stopApp(server, db);
  }
});

test('an open-price line can be multiplied too', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await enter(base, '45'); // two identical bags at R45

    await fetch(`${base}/till/line/0`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: signedIn },
      body: new URLSearchParams({ qty: '2' }),
      redirect: 'manual',
    });

    assert.match(await page(base), /id="total"[\s\S]{0,80}?R90\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('till name search does not offer a deactivated product', async () => {
  const { db, milk } = shop();
  deactivateProduct(db, milk);
  const { server, base } = await startApp(db);

  try {
    const html = await page(base, '/till?q=milk');
    assert.doesNotMatch(html, /Milk 1L/, 'a deactivated product is not found when searched');
    assert.match(await page(base, '/till?q=bread'), /Brown bread/, 'an active match still appears');
  } finally {
    await stopApp(server, db);
  }
});

// Cash cannot be handed over in 1c or 2c, so the cash line for the last cent or
// two is R0.00 and the whole of it is the rounding adjustment. That used to
// reach the database as a payment of nothing, which it refuses, and the
// cashier saw "could not save" for an ordinary card-plus-cash sale.
test('cash for the last 1c or 2c closes the sale with a rounding adjustment and no empty payment', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const post = (path, fields) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: signedIn },
        body: new URLSearchParams(fields),
        redirect: 'manual',
      });

    await enter(base, '17.52');
    await post('/till/pay', { method: 'CARD', amount: '17.50', card_ok: '1' });
    const response = await post('/till/pay', { method: 'CASH', amount: '1' });

    assert.equal(response.status, 302, 'the sale is saved, not a 500');
    assert.deepEqual(db.prepare('SELECT total_cents FROM sales').all(), [{ total_cents: 1752 }]);
    assert.deepEqual(db.prepare('SELECT method, amount_cents FROM payments').all(), [{ method: 'CARD', amount_cents: 1750 }]);
    assert.deepEqual(db.prepare('SELECT type, amount_cents FROM adjustments').all(), [{ type: 'ROUNDING', amount_cents: 2 }]);
  } finally {
    await stopApp(server, db);
  }
});
