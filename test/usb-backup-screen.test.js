import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const PASSPHRASE = 'brown bread at seven';

async function startApp() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  createUser(db, { name: 'Nomsa', pin: '2222', role: 'manager' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const stick = mkdtempSync(join(tmpdir(), 'pos-usb-screen-'));
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
    rmSync(stick, { recursive: true, force: true });
  };
  return { db, base, stick, stop };
}

const post = (base, path, fields, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const get = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

test('the owner copies the shop to a USB drive, sealed with a passphrase typed twice', async () => {
  const { base, stick, stop } = await startApp();

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    assert.match(await (await get(base, '/till', cookie)).text(), /href="\/backup"/);

    const form = await (await get(base, '/backup', cookie)).text();
    assert.match(form, /name="folder"/);
    assert.match(form, /name="passphrase"/);
    assert.match(form, /name="passphrase_again"/);
    assert.match(form, /cannot be opened/i, 'warns that a lost passphrase loses the copies');

    const done = await post(base, '/backup', { folder: stick, passphrase: PASSPHRASE, passphrase_again: PASSPHRASE }, cookie);
    assert.equal(done.status, 200);
    const files = readdirSync(join(stick, 'spaza-backups'));
    assert.equal(files.length, 1);
    assert.ok((await done.text()).includes(files[0]));

    const audit = await (await get(base, '/audit', cookie)).text();
    assert.ok(audit.includes('Copied to USB'));
    assert.ok(audit.includes(files[0]));
  } finally {
    await stop();
  }
});

test('a passphrase typed differently, too short, or a missing drive writes nothing', async () => {
  const { base, stick, stop } = await startApp();

  try {
    const cookie = await signIn(base, 'Ayesha', '4917');

    const mismatch = await post(base, '/backup', { folder: stick, passphrase: PASSPHRASE, passphrase_again: 'brown bread at eight' }, cookie);
    assert.equal(mismatch.status, 400);
    assert.match(await mismatch.text(), /do not match/);

    const short = await post(base, '/backup', { folder: stick, passphrase: 'short', passphrase_again: 'short' }, cookie);
    assert.equal(short.status, 400);
    assert.match(await short.text(), /at least 12 characters/);

    const missing = await post(base, '/backup', { folder: join(stick, 'Z'), passphrase: PASSPHRASE, passphrase_again: PASSPHRASE }, cookie);
    assert.equal(missing.status, 400);
    assert.match(await missing.text(), /cannot be found/);

    assert.equal(existsSync(join(stick, 'spaza-backups')), false);
  } finally {
    await stop();
  }
});

test('only the owner can make a USB copy', async () => {
  const { base, stick, stop } = await startApp();

  try {
    for (const [name, pin] of [['Nomsa', '2222'], ['Suraya', '1111']]) {
      const cookie = await signIn(base, name, pin);
      assert.equal((await get(base, '/backup', cookie)).status, 403, name);
      const posted = await post(base, '/backup', { folder: stick, passphrase: PASSPHRASE, passphrase_again: PASSPHRASE }, cookie);
      assert.equal(posted.status, 403, name);
      assert.doesNotMatch(await (await get(base, '/till', cookie)).text(), /href="\/backup"/, name);
    }
    assert.equal(existsSync(join(stick, 'spaza-backups')), false);

    const anonymous = await get(base, '/backup', '');
    assert.equal(anonymous.headers.get('location'), '/login');
  } finally {
    await stop();
  }
});
