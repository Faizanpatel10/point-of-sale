import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { createSession, getSession, destroySession, sessionCount, IDLE_LOCK_MS } from '../src/lib/session.js';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MINUTE = 60_000;

test('the till locks after an hour with nobody touching it', () => {
  assert.equal(IDLE_LOCK_MS, 60 * MINUTE);
  const start = Date.parse('2026-10-12T08:00:00.000Z');
  const token = createSession(7, start);

  assert.deepEqual(getSession(token, start + 59 * MINUTE), { userId: 7 }, 'still in use');
  assert.deepEqual(
    getSession(token, start + 59 * MINUTE + 59 * MINUTE),
    { userId: 7 },
    'each use starts the hour again'
  );
  assert.equal(getSession(token, start + 59 * MINUTE + 59 * MINUTE + 61 * MINUTE), null, 'an hour of nothing');
  assert.equal(getSession(token, start), null, 'and it stays locked; turning a clock back does not reopen it');
});

test('a session left past the lock is forgotten at the next sign-in, not kept for ever', () => {
  createSession(8, Date.parse('2026-10-12T08:00:00.000Z'));
  assert.ok(sessionCount() >= 1);

  createSession(9, Date.parse('2100-01-01T00:00:00.000Z'));
  assert.equal(sessionCount(), 1, 'only the one just made is left');
});

test('a half-rung sale is still there after the lock and signing back in', async () => {
  const db = openDatabase(':memory:');
  migrate(db, join(import.meta.dirname, '..', 'migrations'));
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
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
  const signIn = async () =>
    ((await post('/login', { name: 'Suraya', pin: '1111' })).headers.get('set-cookie') ?? '').split(';')[0];

  try {
    const cookie = await signIn();
    await post('/till/enter', { entry: '6001111111111' }, cookie);

    destroySession(cookie.replace('sid=', ''));
    const locked = await fetch(`${base}/till`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(locked.headers.get('location'), '/login');

    const again = await signIn();
    const till = await (await fetch(`${base}/till`, { headers: { cookie: again } })).text();
    assert.match(till, /Brown bread/);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});
