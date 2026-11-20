import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Nomsa', pin: '2648', role: 'manager' });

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
    tile_order: 2,
  });

  // Unbarcoded, so the grid is the only way to ring it up.
  const cigarette = createProduct(db, {
    name: 'Single cigarette',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 350,
    tile_order: 1,
  });

  return { db, bread, tomatoes, cigarette };
}

// The till turns away anyone without a session, so every request below carries
// this one unless it says otherwise.
let signedIn = '';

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

const post = (base, path, fields, cookie = signedIn) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

const get = (base, path, cookie = signedIn) => fetch(`${base}${path}`, { headers: { cookie } });

async function signIn(base) {
  // Empty on purpose: signing in is what produces the cookie.
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('GET /till opens with an empty cart and a zero total', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await get(base, '/till');
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /R0\.00/, 'the running total starts at zero');
  } finally {
    await stopApp(server, db);
  }
});

test('scanning a known barcode puts the product in the cart', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const scan = await post(base, '/till/enter', { entry: '6001111111111' });
    assert.equal(scan.status, 302);

    const html = await (await get(base, '/till')).text();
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
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/enter', { entry: '6001111111111' });

    const html = await (await get(base, '/till')).text();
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
    const scan = await post(base, '/till/enter', { entry: '6009999999999' });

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
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6009999999999' });

    const saved = await post(
      base,
      '/products/quick-add',
      {
        barcode: '6009999999999',
        name: 'Chips',
        vat_code: 'STD',
        price: '12.50',
        cost: '0',
        return: 'till',
      },
      cookie
    );
    assert.equal(saved.status, 302);
    // Named explicitly: the product list also shows "Chips" and "R12.50", so
    // asserting only on those would pass while landing on the wrong screen.
    assert.match(saved.headers.get('location'), /^\/till/, 'back to the till, not the catalogue');

    // Follow the redirect chain the browser would.
    const back = await get(base, saved.headers.get('location'));
    const html = await back.text();

    assert.match(html, /id="entry-form"/, 'this is the till screen');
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
    const cookie = await signIn(base);
    const saved = await post(
      base,
      '/products/quick-add',
      {
        barcode: '6008888888888',
        name: 'Airtime',
        vat_code: 'STD',
        price: '5.00',
        cost: '0',
      },
      cookie
    );

    assert.equal(saved.headers.get('location'), '/products', 'unchanged when not from the till');
  } finally {
    await stopApp(server, db);
  }
});

test('the tile grid keeps its set order on the grid screen', async () => {
  // The grid came off the till: the one input box rings an unbarcoded item up
  // by price or by name. The grid and its ordering still exist behind the
  // catalogue, so that is where the ordering is checked now.
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const login = await post(base, '/login', { name: 'Nomsa', pin: '2648' }, '');
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const html = await (await get(base, '/products/tiles', cookie)).text();

    assert.match(html, /Single cigarette/);
    assert.match(html, /Tomatoes/);
    assert.ok(
      html.indexOf('Single cigarette') < html.indexOf('Tomatoes'),
      'tile_order decides the order, not the product name'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('the till carries the tile grid in its set order, and one tap rings a tile up', async () => {
  const { db, cigarette, tomatoes } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await (await get(base, '/till')).text();
    const grid = html.slice(html.indexOf('class="tiles"'));
    assert.ok(html.includes('class="tiles"'), 'the grid is on the till');
    assert.ok(grid.includes(`name="product_id" value="${cigarette}"`));
    assert.ok(grid.includes(`name="product_id" value="${tomatoes}"`));
    assert.ok(grid.indexOf('Single cigarette') < grid.indexOf('Tomatoes'), 'tile_order decides the order');
    assert.equal(grid.includes('Brown bread'), false, 'only products put on the grid');

    await post(base, '/till/add', { product_id: String(cigarette) });
    assert.match(await (await get(base, '/till')).text(), /id="total"[\s\S]{0,80}?R3\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('the products list leads a manager to the tile editor', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const login = await post(base, '/login', { name: 'Nomsa', pin: '2648' }, '');
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    assert.ok((await (await get(base, '/products', cookie)).text()).includes('href="/products/tiles"'));
    assert.equal((await (await get(base, '/products')).text()).includes('href="/products/tiles"'), false, 'not a cashier');
  } finally {
    await stopApp(server, db);
  }
});

test('adding a product straight by id still works', async () => {
  const { db, cigarette } = shop();
  const { server, base } = await startApp(db);

  try {
    const added = await post(base, '/till/add', { product_id: String(cigarette) });
    assert.equal(added.status, 302);

    const html = await (await get(base, '/till')).text();
    assert.match(html, /R3\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('searching by name finds a product that has no barcode', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await (await get(base, '/till?q=cigar')).text();

    assert.match(html, /Single cigarette/);
    assert.doesNotMatch(html, /Brown bread/, 'only the matches');
  } finally {
    await stopApp(server, db);
  }
});

test('a weighed product asks for the weight before it joins the cart', async () => {
  const { db, tomatoes } = shop();
  const { server, base } = await startApp(db);

  try {
    const added = await post(base, '/till/add', { product_id: String(tomatoes) });

    assert.equal(added.status, 302);
    assert.match(added.headers.get('location'), /^\/till\/weigh\?/, 'to the scale prompt');

    const prompt = await get(base, added.headers.get('location'));
    const html = await prompt.text();
    assert.equal(prompt.status, 200);
    assert.match(html, /Tomatoes/);
    assert.match(html, /name="weight"/);

    // Nothing was added on the way past.
    assert.match(await (await get(base, '/till')).text(), /R0\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('the weight is priced per kilogram and stored in grams', async () => {
  const { db, tomatoes } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/add', { product_id: String(tomatoes), weight: '1.35' });

    const html = await (await get(base, '/till')).text();
    assert.match(html, /value="1350"/, 'grams on screen, not a decimal');
    assert.match(html, /R52\.31/, '1.35kg at R38.75 per kg');
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable weight is refused rather than guessed', async () => {
  const { db, tomatoes } = shop();
  const { server, base } = await startApp(db);

  try {
    const added = await post(base, '/till/add', { product_id: String(tomatoes), weight: 'heavy' });

    assert.equal(added.status, 400);
    assert.match(await (await get(base, '/till')).text(), /R0\.00/, 'nothing was added');
  } finally {
    await stopApp(server, db);
  }
});

test('changing a quantity retotals the line and the sale', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    const changed = await post(base, '/till/line/0', { qty: '4' });
    assert.equal(changed.status, 302);

    const html = await (await get(base, '/till')).text();
    assert.match(html, /R70\.00/, 'four loaves at R17.50');
  } finally {
    await stopApp(server, db);
  }
});

test('setting a quantity to zero takes the line off the sale', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/line/0', { qty: '0' });

    const html = await (await get(base, '/till')).text();
    assert.doesNotMatch(html, /Brown bread/);
    assert.match(html, /R0\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('a quantity with a decimal point is refused, not truncated', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    // parseInt would read this as 1 and charge for one loaf without a word.
    await post(base, '/till/line/0', { qty: '2.9' });

    const html = await (await get(base, '/till')).text();
    assert.match(html, /R17\.50/, 'the line is left exactly as it was');
    assert.match(html, /value="1"/);
  } finally {
    await stopApp(server, db);
  }
});

test('removing a line takes the right one off', async () => {
  const { db, cigarette } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/add', { product_id: String(cigarette) });

    await post(base, '/till/line/0/remove', {});

    const html = await (await get(base, '/till')).text();
    assert.doesNotMatch(html, /Brown bread/, 'the first line went');
    assert.match(html, /Single cigarette/, 'the second stayed');
    assert.match(html, /R3\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('a weighed line can be re-weighed without being removed', async () => {
  const { db, tomatoes } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/add', { product_id: String(tomatoes), weight: '1.35' });

    // The customer takes some off the scale. Grams, because that is what the
    // line holds.
    await post(base, '/till/line/0', { qty: '900' });

    const html = await (await get(base, '/till')).text();
    assert.match(html, /value="900"/);
    assert.match(html, /R34\.88/, '0.9kg at R38.75 per kg');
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
    // Each app is signed into separately, so each carries its own cookie.
    await post(one.base, '/till/enter', { entry: '6001111111111' }, one.cookie);

    const otherTill = await (await get(two.base, '/till', two.cookie)).text();
    assert.doesNotMatch(otherTill, /Brown bread/);
    assert.match(otherTill, /R0\.00/);
  } finally {
    await stopApp(one.server, first.db);
    await stopApp(two.server, second.db);
  }
});
