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
  const hamper = createProduct(db, {
    name: 'Hamper',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 10000,
  });
  addBarcode(db, hamper, '6003333333333');
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  return { db, hamper, cashier, manager };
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

// The price form on the first cart line.
const priceForm = (html) => {
  const start = html.indexOf('action="/till/line/0/price"');
  return start === -1 ? '' : html.slice(start, html.indexOf('</form>', start));
};

test('a small reduction needs nobody', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' }); // R100

    const response = await post(base, '/till/line/0/price', { price: '85.00' }, cookie);

    assert.equal(response.status, 302, 'R15 off is under the threshold');
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R85\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('putting the price up needs nobody either', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const response = await post(base, '/till/line/0/price', { price: '150.00' }, cookie);

    assert.equal(response.status, 302, 'the shop is not losing money');
  } finally {
    await stopApp(server, db);
  }
});

test('a big reduction asks for a manager on the line itself', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    // R30 off is the same money as a R30 discount, which needs signing.
    const refused = await post(base, '/till/line/0/price', { price: '70.00' }, cookie);

    assert.equal(refused.status, 401);
    const form = priceForm(await refused.text());
    assert.match(form, /name="manager_name"/, 'asked where the cashier is looking');
    assert.match(form, /name="manager_pin"/);
    assert.match(form, /value="70\.00"/, 'holding the price they typed');
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R100\.00/, 'and nothing changed yet');
  } finally {
    await stopApp(server, db);
  }
});

test('the manager signs it and the line is repriced', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const signed = await post(
      base,
      '/till/line/0/price',
      { price: '70.00', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );

    assert.equal(signed.status, 302);
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R70\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong manager PIN keeps asking and changes nothing', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const wrong = await post(
      base,
      '/till/line/0/price',
      { price: '70.00', manager_name: 'Mo', manager_pin: '0000' },
      cookie
    );

    assert.equal(wrong.status, 401);
    assert.match(priceForm(await wrong.text()), /name="manager_pin"/);
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R100\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('stepping the price down in stages does not slip past the threshold', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' }); // R100

    // R15 off: allowed on its own.
    assert.equal((await post(base, '/till/line/0/price', { price: '85.00' }, cookie)).status, 302);

    // Another R10 off. Measured against the last price this is small, but the
    // line is now R25 below what the shelf said — which is what matters.
    const refused = await post(base, '/till/line/0/price', { price: '75.00' }, cookie);

    assert.equal(refused.status, 401, 'the total reduction is what counts');
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R85\.00/, 'still at the signed price');
  } finally {
    await stopApp(server, db);
  }
});

test('the threshold counts the whole line, not the unit price', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });
    await post(base, '/till/line/0', { qty: '4' }); // four hampers, R400

    // R6 off each is R24 off the line: over the threshold once multiplied.
    const refused = await post(base, '/till/line/0/price', { price: '94.00' }, cookie);

    assert.equal(refused.status, 401);
  } finally {
    await stopApp(server, db);
  }
});

test('repricing still needs somebody signed in at the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6003333333333' });

    // The empty cookie is the point of this test: the till itself now turns
    // away a request carrying no session, before any threshold is measured.
    const response = await post(base, '/till/line/0/price', { price: '70.00' }, '');

    assert.equal(response.status, 302, 'no session, no large reduction');
    assert.equal(response.headers.get('location'), '/login');
    assert.match(await till(base), /id="total"[\s\S]{0,80}?R100\.00/);
  } finally {
    await stopApp(server, db);
  }
});
