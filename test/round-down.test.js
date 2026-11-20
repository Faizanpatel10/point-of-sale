import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// The till turns anyone without a session away to /login, so every request
// below carries the cashier signed in when the app started.
let signedIn = '';

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  return { db, cashier, manager };
}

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
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const till = async (base, cookie = signedIn) =>
  (await fetch(`${base}/till`, { headers: { cookie } })).text();

// The round-down form on the till, so a manager field on some other form
// cannot make these pass.
const roundDownForm = (html) => {
  const start = html.indexOf('class="round-down"');
  return start === -1 ? '' : html.slice(start, html.indexOf('</form>', start));
};

test('an ordinary round-down asks for nobody', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' });

    const response = await post(base, '/till/adjust', { type: 'ROUNDING', amount: '0.50' }, cookie);

    assert.equal(response.status, 302);
    const html = await till(base);
    assert.match(html, /id="remaining"[\s\S]{0,120}?R99\.50/);
    assert.doesNotMatch(roundDownForm(html), /manager_pin/, 'no field the cashier does not need');
  } finally {
    await stopApp(server, db);
  }
});

test('a large round-down asks for a manager on the spot, keeping the amount', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' });

    // Over the R20 threshold. Before, this refused with no way forward.
    const refused = await post(base, '/till/adjust', { type: 'ROUNDING', amount: '25.00' }, cookie);

    assert.equal(refused.status, 401);
    const html = await refused.text();
    const form = roundDownForm(html);
    assert.match(form, /name="manager_name"/, 'the fields appear where the cashier is looking');
    assert.match(form, /name="manager_pin"/);
    assert.match(form, /value="25\.00"/, 'and the amount they typed is still there');
    assert.match(html, /role="alert"/, 'with a line saying why');
  } finally {
    await stopApp(server, db);
  }
});

test('the manager signs it on the till and the round-down goes through', async () => {
  const { db, manager } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' });
    await post(base, '/till/adjust', { type: 'ROUNDING', amount: '25.00' }, cookie);

    const signed = await post(
      base,
      '/till/adjust',
      { type: 'ROUNDING', amount: '25.00', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );

    assert.equal(signed.status, 302);
    assert.match(await till(base), /id="remaining"[\s\S]{0,120}?R75\.00/);

    await post(base, '/till/pay', { method: 'CASH', amount: '75.00' }, cookie);
    const adjustment = db.prepare('SELECT type, amount_cents, authorised_by FROM adjustments').get();
    assert.deepEqual(adjustment, { type: 'ROUNDING', amount_cents: 2500, authorised_by: manager });
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong manager PIN leaves the fields up rather than dropping the cashier', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '100' });

    const wrong = await post(
      base,
      '/till/adjust',
      { type: 'ROUNDING', amount: '25.00', manager_name: 'Mo', manager_pin: '0000' },
      cookie
    );

    assert.equal(wrong.status, 401);
    const form = roundDownForm(await wrong.text());
    assert.match(form, /name="manager_pin"/, 'still asking, not refusing outright');
    assert.match(form, /value="25\.00"/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM adjustments').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});
