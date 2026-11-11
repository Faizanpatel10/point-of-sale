import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const ROOT = join(import.meta.dirname, '..');

// These refusals are shown on a screen as they are, so their words have to
// come from the locale file like every other string a cashier reads.
const SHOWN_ON_SCREEN = [
  'src/lib/stock.js',
  'src/lib/products.js',
  'src/lib/import-products.js',
  'src/lib/returns.js',
  'src/lib/shifts.js',
  'src/routes/products.js',
];

test('every refusal a screen shows takes its words from the locale file', () => {
  for (const file of SHOWN_ON_SCREEN) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    const calls = source.split('new Refusal(').slice(1);
    for (const call of calls) {
      const message = call.slice(call.indexOf(',') + 1).trimStart();
      assert.ok(
        message.startsWith('t(') || message.startsWith('`${t(') || message.startsWith('lineMessage('),
        `${file}: new Refusal(${call.slice(0, 80)}`
      );
    }
  }
});

test('a form the database turns away says so in words, not as a SQLite error', async () => {
  const db = openDatabase(':memory:');
  migrate(db, join(ROOT, 'migrations'));
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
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

  try {
    const cookie = ((await post('/login', { name: 'Nomsa', pin: '2222' }, '')).headers.get('set-cookie') ?? '').split(';')[0];
    const response = await post(
      `/products/${bread}`,
      { name: 'Brown bread', price: '17.50', vat_code: 'ZER', sell_by: 'EACH', category_id: '9999' },
      cookie
    );
    assert.equal(response.status, 400);
    const html = await response.text();
    assert.doesNotMatch(html, /constraint/i);
    assert.ok(html.includes('could not be saved'));
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});
