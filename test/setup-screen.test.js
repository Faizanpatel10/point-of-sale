import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const EMPTY_ENV = 'PORT=3000\nBACKUP_PASSPHRASE=\n';
const PASSPHRASE = 'brown bread at seven';

async function startApp({ people = [], env = EMPTY_ENV, passphrase } = {}) {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  for (const person of people) createUser(db, person);
  const directory = mkdtempSync(join(tmpdir(), 'pos-setup-'));
  const envPath = join(directory, '.env');
  writeFileSync(envPath, env);
  const before = process.env.BACKUP_PASSPHRASE;
  if (passphrase === undefined) delete process.env.BACKUP_PASSPHRASE;
  else process.env.BACKUP_PASSPHRASE = passphrase;

  const backupDir = join(directory, 'backups');
  const backups = () => (existsSync(backupDir) ? readdirSync(backupDir) : []);
  const server = createApp(db, { envPath, backupDir, dataDir: directory }).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
    if (before === undefined) delete process.env.BACKUP_PASSPHRASE;
    else process.env.BACKUP_PASSPHRASE = before;
    rmSync(directory, { recursive: true, force: true });
  };
  const envFile = () => readFileSync(envPath, 'utf8');
  return { db, base, envFile, backups, stop };
}

const post = (base, path, fields, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
const get = (base, path, cookie = '') => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const SETUP = { name: 'Ayesha', pin: '4917', pin_again: '4917', passphrase: PASSPHRASE, passphrase_again: PASSPHRASE };
const OWNER = { name: 'Ayesha', pin: '4917', role: 'owner' };

test('a till with nobody on it sends sign-in to the setup page', async () => {
  const { base, stop } = await startApp();
  try {
    const login = await get(base, '/login');
    assert.equal(login.status, 302);
    assert.equal(login.headers.get('location'), '/setup');

    const page = await (await get(base, '/setup')).text();
    for (const field of ['name', 'pin', 'pin_again', 'passphrase', 'passphrase_again']) {
      assert.ok(page.includes(`name="${field}"`), field);
    }
  } finally {
    await stop();
  }
});

test('setup makes the owner and saves the backup passphrase, then the owner signs in', async () => {
  const { db, base, envFile, stop } = await startApp();
  try {
    const done = await post(base, '/setup', SETUP);
    assert.equal(done.status, 302);
    assert.equal(done.headers.get('location'), '/login');

    const owner = db.prepare('SELECT name, role FROM users').all();
    assert.deepEqual(owner.map((row) => ({ ...row })), [{ name: 'Ayesha', role: 'owner' }]);
    assert.equal(parse(envFile()).BACKUP_PASSPHRASE, PASSPHRASE);
    assert.equal(process.env.BACKUP_PASSPHRASE, PASSPHRASE);
    assert.ok(!envFile().includes('4917'), 'the PIN is never written to .env');

    assert.notEqual(await signIn(base, 'Ayesha', '4917'), '');
    assert.equal((await get(base, '/login')).status, 200, 'sign-in is the normal page again');
  } finally {
    await stop();
  }
});

// No backup is taken while the till is empty, so the first one is taken here,
// the moment there is something to lose and a passphrase to seal it with.
// Otherwise a new shop has no backup, and a red light, for its first hour.
test('setup takes the first backup, sealed with the new passphrase', async () => {
  const { base, backups, stop } = await startApp();
  try {
    assert.deepEqual(backups(), [], 'nothing before setup');

    assert.equal((await post(base, '/setup', SETUP)).status, 302);

    assert.equal(backups().length, 1);
    assert.ok(backups()[0].startsWith('pos-') && backups()[0].endsWith('.db.enc'), backups()[0]);

    const cookie = await signIn(base, 'Ayesha', '4917');
    const checks = await (await get(base, '/checks', cookie)).text();
    assert.ok(!checks.includes('not encrypted'), 'no plain copy for the light to complain about');
    assert.ok(checks.includes('Last backup:'));
  } finally {
    await stop();
  }
});

test('anything wrong on the setup form is refused and nothing is saved', async () => {
  const { db, base, envFile, stop } = await startApp();
  try {
    for (const wrong of [
      { name: '  ' },
      { pin: '1234', pin_again: '1234' },
      { pin: '12', pin_again: '12' },
      { pin_again: '4918' },
      { passphrase: 'too short', passphrase_again: 'too short' },
      { passphrase_again: 'brown bread at eight' },
    ]) {
      const response = await post(base, '/setup', { ...SETUP, ...wrong });
      assert.equal(response.status, 400, JSON.stringify(wrong));
      assert.match(await response.text(), /role="alert"/);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
    assert.equal(envFile(), EMPTY_ENV);
  } finally {
    await stop();
  }
});

test('once anyone exists, setup cannot make another owner or touch the passphrase', async () => {
  const retired = { name: 'Old Mo', pin: '2580', role: 'owner' };
  const { db, base, envFile, stop } = await startApp({ people: [retired] });
  db.prepare('UPDATE users SET active = 0').run();
  try {
    const page = await get(base, '/setup');
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');

    const sneaky = await post(base, '/setup', { ...SETUP, name: 'Intruder' });
    assert.equal(sneaky.status, 403);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Intruder'").get().n, 0);
    assert.equal(envFile(), EMPTY_ENV);
  } finally {
    await stop();
  }
});

test('a passphrase already in .env is kept, and setup asks only for the owner', async () => {
  const kept = 'an older sentence here';
  const { db, base, envFile, stop } = await startApp({ env: `BACKUP_PASSPHRASE='${kept}'\n`, passphrase: kept });
  try {
    const page = await (await get(base, '/setup')).text();
    assert.ok(!page.includes('name="passphrase"'));
    assert.match(page, /already set/);

    const done = await post(base, '/setup', { name: 'Ayesha', pin: '4917', pin_again: '4917' });
    assert.equal(done.status, 302);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
    assert.equal(parse(envFile()).BACKUP_PASSPHRASE, kept);
  } finally {
    await stop();
  }
});

test('the owner locks the hourly backups from the Backup screen', async () => {
  const { base, envFile, stop } = await startApp({ people: [OWNER] });
  try {
    const cookie = await signIn(base, 'Ayesha', '4917');
    const form = await (await get(base, '/backup', cookie)).text();
    assert.ok(form.includes('name="backup_passphrase"'));
    assert.ok(form.includes('name="backup_passphrase_again"'));

    const mismatch = await post(base, '/backup/passphrase', { backup_passphrase: PASSPHRASE, backup_passphrase_again: 'brown bread at eight' }, cookie);
    assert.equal(mismatch.status, 400);
    const short = await post(base, '/backup/passphrase', { backup_passphrase: 'too short', backup_passphrase_again: 'too short' }, cookie);
    assert.equal(short.status, 400);
    assert.equal(envFile(), EMPTY_ENV);

    const done = await post(base, '/backup/passphrase', { backup_passphrase: PASSPHRASE, backup_passphrase_again: PASSPHRASE }, cookie);
    assert.equal(done.status, 200);
    assert.equal(parse(envFile()).BACKUP_PASSPHRASE, PASSPHRASE);

    const after = await (await get(base, '/backup', cookie)).text();
    assert.ok(!after.includes('name="backup_passphrase"'), 'no form once it is set');
    assert.match(after, /cannot be changed here/);

    const again = await post(base, '/backup/passphrase', { backup_passphrase: 'a different sentence', backup_passphrase_again: 'a different sentence' }, cookie);
    assert.equal(again.status, 400);
    assert.equal(parse(envFile()).BACKUP_PASSPHRASE, PASSPHRASE);
  } finally {
    await stop();
  }
});

test('only the owner can set the backup passphrase', async () => {
  const { base, envFile, stop } = await startApp({
    people: [OWNER, { name: 'Nomsa', pin: '2222', role: 'manager' }, { name: 'Suraya', pin: '3690', role: 'cashier' }],
  });
  try {
    for (const [name, pin] of [['Nomsa', '2222'], ['Suraya', '3690']]) {
      const cookie = await signIn(base, name, pin);
      const response = await post(base, '/backup/passphrase', { backup_passphrase: PASSPHRASE, backup_passphrase_again: PASSPHRASE }, cookie);
      assert.equal(response.status, 403, name);
    }
    const anonymous = await post(base, '/backup/passphrase', { backup_passphrase: PASSPHRASE, backup_passphrase_again: PASSPHRASE });
    assert.equal(anonymous.headers.get('location'), '/login');
    assert.equal(envFile(), EMPTY_ENV);
  } finally {
    await stop();
  }
});
