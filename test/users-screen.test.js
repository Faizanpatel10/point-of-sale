import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser, findUserByName } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const manager = createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  return { db, owner, manager, cashier };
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

const get = (base, path, cookie = '') => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

test('the owner sees everyone and their role, and never a PIN', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const page = await get(base, '/users', cookie);
    const html = await page.text();

    assert.equal(page.status, 200);
    for (const name of ['Ayesha', 'Nomsa', 'Suraya']) assert.match(html, new RegExp(name));
    assert.match(html, /Ayesha\s+\(Owner\)/);
    assert.match(html, /Nomsa\s+\(Manager\)/);
    assert.match(html, /Suraya\s+\(Cashier\)/);
    assert.match(html, /placeholder="Type new PIN"/);
    assert.match(html, /placeholder="Retype new PIN"/);
    assert.doesNotMatch(html, /pin_hash|pin_salt/);

    const till = await (await get(base, '/till', cookie)).text();
    assert.ok(till.includes('href="/users"'), 'the owner can reach it from the till');
  } finally {
    await stopApp(server, db);
  }
});

test('a manager or a cashier is turned away from the users screen', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    for (const [name, pin] of [['Nomsa', '2222'], ['Suraya', '1111']]) {
      const cookie = await signIn(base, name, pin);
      assert.equal((await get(base, '/users', cookie)).status, 403, name);
      assert.equal((await post(base, '/users', { name: 'Thabo', pin: '5729', role: 'owner' }, cookie)).status, 403);
      assert.equal((await post(base, `/users/${cashier}/role`, { role: 'owner' }, cookie)).status, 403);
      assert.ok(!(await (await get(base, '/till', cookie)).text()).includes('href="/users"'));
    }
    assert.equal(findUserByName(db, 'Thabo'), null);
    assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(cashier).role, 'cashier');
  } finally {
    await stopApp(server, db);
  }
});

test('the owner adds a person, who can then sign in with their own PIN', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const added = await post(base, '/users', { name: 'Thabo', pin: '5729', pin_again: '5729', role: 'cashier' }, cookie);

    assert.equal(added.status, 302);
    const thabo = await post(base, '/login', { name: 'Thabo', pin: '5729' });
    assert.equal(thabo.headers.get('location'), '/till');

    const logged = db.prepare("SELECT action, after FROM audit_log WHERE action = 'USER_ADDED'").get();
    assert.equal(logged.action, 'USER_ADDED');
    assert.deepEqual(JSON.parse(logged.after), { name: 'Thabo', role: 'cashier' });
    assert.doesNotMatch(logged.after, /5729/);
    const audit = await (await get(base, '/audit', cookie)).text();
    assert.match(audit, /Person added/);
    assert.match(audit, /Thabo/);
    assert.doesNotMatch(audit, /5729/);
  } finally {
    await stopApp(server, db);
  }
});

test('adding a person refuses an obvious PIN, a mistyped second PIN, and a name already taken', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const obvious = await post(base, '/users', { name: 'Thabo', pin: '1234', pin_again: '1234', role: 'cashier' }, cookie);
    const short = await post(base, '/users', { name: 'Thabo', pin: '572', pin_again: '572', role: 'cashier' }, cookie);
    const mismatch = await post(base, '/users', { name: 'Thabo', pin: '5729', pin_again: '5728', role: 'cashier' }, cookie);
    const taken = await post(base, '/users', { name: 'suraya', pin: '5729', pin_again: '5729', role: 'cashier' }, cookie);

    assert.equal(obvious.status, 400);
    assert.match(await obvious.text(), /too easy to guess/);
    assert.equal(short.status, 400);
    assert.match(await short.text(), /at least 4 digits/);
    assert.equal(mismatch.status, 400);
    assert.match(await mismatch.text(), /did not match/);
    assert.equal(taken.status, 400);
    assert.match(await taken.text(), /already/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 3);
  } finally {
    await stopApp(server, db);
  }
});

test('the owner resets a PIN, changes a role, and retires and brings back a person', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const suraya = await signIn(base, 'Suraya', '1111');

    assert.equal((await post(base, `/users/${cashier}/pin`, { pin: '1111', pin_again: '1111' }, cookie)).status, 400);
    assert.equal((await post(base, `/users/${cashier}/pin`, { pin: '6084', pin_again: '6084' }, cookie)).status, 302);
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '6084' })).headers.get('location'), '/till');

    assert.equal((await post(base, `/users/${cashier}/role`, { role: 'manager' }, cookie)).status, 302);
    assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(cashier).role, 'manager');
    assert.equal((await post(base, `/users/${cashier}/role`, { role: 'wizard' }, cookie)).status, 400);

    assert.equal((await post(base, `/users/${cashier}/retire`, {}, cookie)).status, 302);
    assert.equal((await get(base, '/till', suraya)).headers.get('location'), '/login', 'signed out at once');
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '6084' })).headers.get('location'), '/login?failed=1');

    assert.equal((await post(base, `/users/${cashier}/restore`, {}, cookie)).status, 302);
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '6084' })).headers.get('location'), '/till');
  } finally {
    await stopApp(server, db);
  }
});

test('the last owner cannot retire themselves or stop being owner', async () => {
  const { db, owner } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const retire = await post(base, `/users/${owner}/retire`, {}, cookie);
    const demote = await post(base, `/users/${owner}/role`, { role: 'cashier' }, cookie);

    assert.equal(retire.status, 400);
    assert.match(await retire.text(), /at least one owner/);
    assert.equal(demote.status, 400);
    assert.deepEqual(db.prepare('SELECT role, active FROM users WHERE id = ?').get(owner), { role: 'owner', active: 1 });
  } finally {
    await stopApp(server, db);
  }
});

test('anyone can change their own PIN, but only by knowing the current one', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    const page = await (await get(base, '/account/pin', cookie)).text();
    assert.match(page, /name="current_pin"/);

    const wrong = await post(base, '/account/pin', { current_pin: '0000', pin: '6084', pin_again: '6084' }, cookie);
    const easy = await post(base, '/account/pin', { current_pin: '1111', pin: '7777', pin_again: '7777' }, cookie);

    assert.equal(wrong.status, 400);
    assert.match(await wrong.text(), /current PIN/);
    assert.equal(easy.status, 400);
    assert.match(await easy.text(), /too easy to guess/);
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '1111' })).headers.get('location'), '/till', 'unchanged so far');

    const changed = await post(base, '/account/pin', { current_pin: '1111', pin: '6084', pin_again: '6084' }, cookie);
    assert.equal(changed.status, 302);
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '6084' })).headers.get('location'), '/till');
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '1111' })).headers.get('location'), '/login?failed=1');
    assert.ok(!(await (await get(base, '/till', cookie)).text()).includes('href="/account/pin"'));
    assert.ok((await (await get(base, '/till/more', cookie)).text()).includes('href="/account/pin"'));
  } finally {
    await stopApp(server, db);
  }
});

// Someone who finds the till signed in could otherwise try every current PIN,
// then set their own and lock the real person out.
test('five wrong current PINs stop the PIN change for a minute, even with the right one', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base, 'Suraya', '1111');
    for (let i = 0; i < 5; i++) {
      await post(base, '/account/pin', { current_pin: '0000', pin: '6084', pin_again: '6084' }, cookie);
    }
    const right = await post(base, '/account/pin', { current_pin: '1111', pin: '6084', pin_again: '6084' }, cookie);

    assert.equal(right.status, 400);
    assert.match(await right.text(), /Too many wrong PINs/);
    assert.equal((await post(base, '/login', { name: 'Suraya', pin: '1111' })).headers.get('location'), '/till', 'PIN unchanged');
  } finally {
    await stopApp(server, db);
  }
});

// A PIN is reset because it leaked. Whoever signed in with the leaked one
// must not stay signed in until the idle lock.
test('when the owner resets a PIN, that person is signed out everywhere', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const suraya = await signIn(base, 'Suraya', '1111');
    const owner = await signIn(base, 'Ayesha', '4917');
    assert.equal((await get(base, '/till', suraya)).status, 200);

    await post(base, `/users/${cashier}/pin`, { pin: '6084', pin_again: '6084' }, owner);

    assert.equal((await get(base, '/till', suraya)).headers.get('location'), '/login');
    assert.equal((await get(base, '/till', owner)).status, 200, 'the owner who reset it stays signed in');
  } finally {
    await stopApp(server, db);
  }
});

test('changing your own PIN signs out your other sessions, not this one', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const here = await signIn(base, 'Suraya', '1111');
    const elsewhere = await signIn(base, 'Suraya', '1111');

    await post(base, '/account/pin', { current_pin: '1111', pin: '6084', pin_again: '6084' }, here);

    assert.equal((await get(base, '/till', here)).status, 200);
    assert.equal((await get(base, '/till', elsewhere)).headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});
