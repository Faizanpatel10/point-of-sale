import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

async function twoCashiers(run) {
  const db = openDatabase(':memory:');
  migrate(db, join(import.meta.dirname, '..', 'migrations'));
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  createUser(db, { name: 'Thabo', pin: '2222', role: 'cashier' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  const milk = createProduct(db, { name: 'Long life milk', sell_by: 'EACH', vat_code: 'STD', price_cents: 2299 });
  addBarcode(db, milk, '6002222222222');
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, fields, cookie = '') =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  const signIn = async (name, pin) =>
    ((await post('/login', { name, pin })).headers.get('set-cookie') ?? '').split(';')[0];
  const till = async (cookie) => (await fetch(`${base}/till`, { headers: { cookie } })).text();

  try {
    await run({ post, till, suraya: await signIn('Suraya', '1111'), thabo: await signIn('Thabo', '2222') });
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
}

test('each signed-in cashier rings up their own sale', () =>
  twoCashiers(async ({ post, till, suraya, thabo }) => {
    await post('/till/enter', { entry: '6001111111111' }, suraya);
    assert.doesNotMatch(await till(thabo), /Brown bread/, 'Suraya’s bread is not on Thabo’s sale');

    await post('/till/enter', { entry: '6002222222222' }, thabo);
    const hers = await till(suraya);
    assert.match(hers, /Brown bread/);
    assert.doesNotMatch(hers, /Long life milk/, 'Thabo’s milk is not on Suraya’s sale');
    assert.match(await till(thabo), /Long life milk/);
  }));

test('a held sale can be recalled by whoever is serving', () =>
  twoCashiers(async ({ post, till, suraya, thabo }) => {
    await post('/till/enter', { entry: '6001111111111' }, suraya);
    await post('/till/hold', {}, suraya);
    assert.doesNotMatch(await till(suraya), /Brown bread/, 'held, so off her till');

    await post('/till/recall/1', {}, thabo);
    assert.match(await till(thabo), /Brown bread/);
  }));
