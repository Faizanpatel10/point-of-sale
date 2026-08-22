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
  const bread = { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };
  bread.id = createProduct(db, bread);
  addBarcode(db, bread.id, '6001111111111');
  return { db, bread };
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

async function signIn(base) {
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

// The till is the screen the shop lives on, and it was the one screen anybody
// could open. Ringing up needed nobody: only paying asked who was serving.
test('the till is not open to somebody who has not signed in', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    for (const path of ['/till', '/till/more', '/till/added', '/till/weigh']) {
      const response = await fetch(`${base}${path}`, { redirect: 'manual' });
      assert.equal(response.status, 302, `${path} turns them away`);
      assert.equal(response.headers.get('location'), '/login');
    }
  } finally {
    await stopApp(server, db);
  }
});

test('nothing can be rung up without signing in either', async () => {
  const { db, bread } = shop();
  const { server, base } = await startApp(db);

  try {
    const blocked = [
      ['/till/enter', { entry: '6001111111111' }],
      ['/till/add', { product_id: String(bread.id) }],
      ['/till/hold', {}],
      ['/till/next', {}],
    ];

    for (const [path, fields] of blocked) {
      const response = await post(base, path, fields);
      assert.equal(response.headers.get('location'), '/login', `${path} turns them away`);
    }

    // And the cart they tried to build is not waiting for the next person.
    const cookie = await signIn(base);
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    assert.doesNotMatch(till, /Brown bread/, 'the anonymous scan never landed');
  } finally {
    await stopApp(server, db);
  }
});

test('a signed-in cashier still gets the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const response = await fetch(`${base}/till`, { headers: { cookie } });

    assert.equal(response.status, 200);
  } finally {
    await stopApp(server, db);
  }
});

// A cashier finishing a shift has to be able to stop being the name on the next
// sale. Until now the only way out was closing the browser.
test('signing out ends the shift', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const response = await post(base, '/logout', {}, cookie);

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');

    const after = await fetch(`${base}/till`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(after.headers.get('location'), '/login', 'the old cookie opens nothing');
  } finally {
    await stopApp(server, db);
  }
});

test('signing out throws the token away, not just the cookie', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const response = await post(base, '/logout', {}, cookie);

    assert.match(response.headers.get('set-cookie') ?? '', /sid=/, 'the browser is told to drop it');

    // The point of the test: a cookie written down before signing out is dead
    // too, because the session is gone from the server and not merely unsent.
    const replayed = await fetch(`${base}/till`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(replayed.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});

test('signing out when nobody is signed in is not an error', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await post(base, '/logout', {});

    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});

test('the way out is on More, not on the till beside Cash', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    const more = await (await fetch(`${base}/till/more`, { headers: { cookie } })).text();
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();

    assert.match(more, /action="\/logout"/, 'More offers it');
    assert.match(more, /Sign out/);
    assert.doesNotMatch(till, /action="\/logout"/, 'the busy screen cannot mis-tap it');
  } finally {
    await stopApp(server, db);
  }
});
