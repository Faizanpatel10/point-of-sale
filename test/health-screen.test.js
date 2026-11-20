import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { backupFileName, startBackupSchedule } from '../src/lib/backup.js';
import { recordAudit } from '../src/lib/audit.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function startApp() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const backupDir = mkdtempSync(join(tmpdir(), 'pos-health-screen-'));
  const server = createApp(db, { backupDir, dataDir: backupDir }).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
    rmSync(backupDir, { recursive: true, force: true });
  };
  return { db, base, cookie, backupDir, stop };
}

const page = async (base, path, cookie) =>
  (await fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' })).text();

test('with no backup the till shows a red light that leads to what is wrong', async () => {
  const { base, cookie, stop } = await startApp();

  try {
    const till = await page(base, '/till', cookie);
    assert.ok(till.includes('href="/checks"'), 'the light is a link');
    assert.ok(till.includes('health-light--bad'));

    const checks = await page(base, '/checks', cookie);
    assert.match(checks, /Backup/);
    assert.match(checks, /No backup has been taken/);
    assert.match(checks, /Disk space/);
    assert.match(checks, /Clock/);
  } finally {
    await stop();
  }
});

test('the checks page says when the last backup failed and why', async () => {
  const { db, base, cookie, backupDir, stop } = await startApp();

  try {
    const broken = openDatabase(':memory:');
    broken.close();
    startBackupSchedule(broken, backupDir, { onError: () => {} })();

    const checks = await page(base, '/checks', cookie);
    assert.match(checks, /The last backup failed at/);
    assert.match(checks, /not open/);
    startBackupSchedule(db, backupDir, { onError: () => {} })();
  } finally {
    await stop();
  }
});

test('the checks page says when the backup folder cannot be read', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const dir = mkdtempSync(join(tmpdir(), 'pos-health-screen-'));
  const notAFolder = join(dir, 'backups');
  writeFileSync(notAFolder, 'a file where the folder should be');
  const server = createApp(db, { backupDir: notAFolder, dataDir: dir }).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
      redirect: 'manual',
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(await page(base, '/checks', cookie), /The backup folder cannot be read:/);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the checks page says when the newest backup is not sealed, and how to fix it', async () => {
  const { base, cookie, backupDir, stop } = await startApp();

  try {
    writeFileSync(join(backupDir, backupFileName(new Date())), '');
    assert.match(await page(base, '/checks', cookie), /A backup in the backups folder is not encrypted/);
  } finally {
    await stop();
  }
});

test('a fresh backup and a USB copy this week turn the light green', async () => {
  const { db, base, cookie, backupDir, stop } = await startApp();

  try {
    writeFileSync(join(backupDir, `${backupFileName(new Date())}.enc`), '');
    const before = await page(base, '/till', cookie);
    assert.ok(before.includes('health-light--bad'), 'still red: no USB copy yet');
    assert.match(await page(base, '/checks', cookie), /USB copy/);

    recordAudit(db, { userId: 1, action: 'USB_BACKUP', entity: 'backup' });
    const till = await page(base, '/till', cookie);
    assert.ok(till.includes('health-light--ok'));
    assert.equal(till.includes('health-light--bad'), false);
  } finally {
    await stop();
  }
});

test('the checks page needs somebody signed in', async () => {
  const { base, stop } = await startApp();

  try {
    const response = await fetch(`${base}/checks`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stop();
  }
});
