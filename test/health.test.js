import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { recordAudit } from '../src/lib/audit.js';
import { healthChecks } from '../src/lib/health.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const GB = 1024 * 1024 * 1024;
const NOW = new Date('2026-08-22T12:00:00.000Z');

function setUp() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const user = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const backupDir = mkdtempSync(join(tmpdir(), 'pos-health-'));
  const plentyOfDisk = () => ({ bavail: 10 * GB, bsize: 1 });
  const done = () => {
    db.close();
    rmSync(backupDir, { recursive: true, force: true });
  };
  return { db, user, backupDir, plentyOfDisk, done };
}

function backupAt(dir, name, when) {
  const path = join(dir, name);
  writeFileSync(path, '');
  utimesSync(path, when, when);
}

const check = (result, key) => result.checks.find((item) => item.key === key);

test('all green: a fresh backup, room on the disk, and a clock that has not gone back', () => {
  const { db, user, backupDir, plentyOfDisk, done } = setUp();
  backupAt(backupDir, 'pos-2026-08-22-1330.db', new Date('2026-08-22T11:30:00.000Z'));
  recordAudit(db, { userId: user, action: 'PRICE', entity: 'product', now: '2026-08-22T11:59:00.000Z' });
  recordAudit(db, { userId: user, action: 'USB_BACKUP', entity: 'backup', now: '2026-08-20T18:00:00.000Z' });

  const result = healthChecks({ db, backupDir, dataDir: backupDir, now: NOW, statfs: plentyOfDisk });

  assert.equal(result.ok, true);
  assert.deepEqual(result.checks.map((item) => [item.key, item.ok]), [
    ['backup', true],
    ['usb', true],
    ['disk', true],
    ['clock', true],
  ]);
  assert.equal(check(result, 'backup').lastAt, '2026-08-22T11:30:00.000Z');
  done();
});

test('the backup goes red when the newest one is over two hours old, or there are none', () => {
  const { db, backupDir, plentyOfDisk, done } = setUp();
  const run = () => healthChecks({ db, backupDir, dataDir: backupDir, now: NOW, statfs: plentyOfDisk });

  assert.equal(check(run(), 'backup').ok, false, 'no backups at all');
  assert.equal(check(run(), 'backup').lastAt, null);

  backupAt(backupDir, 'pos-2026-08-22-1130.db', new Date('2026-08-22T09:30:00.000Z'));
  writeFileSync(join(backupDir, 'notes.txt'), 'not a backup');
  assert.equal(check(run(), 'backup').ok, false, '2.5 hours old; a stray file is not a backup');
  assert.equal(run().ok, false);

  backupAt(backupDir, 'pos-2026-08-22-1200.db', new Date('2026-08-22T10:00:00.000Z'));
  assert.equal(check(run(), 'backup').ok, true, 'exactly two hours is still fine');
  done();
});

test('the USB copy goes red when there has been none in the last 7 days', () => {
  const { db, user, backupDir, plentyOfDisk, done } = setUp();
  const run = () => healthChecks({ db, backupDir, dataDir: backupDir, now: NOW, statfs: plentyOfDisk });

  assert.equal(check(run(), 'usb').ok, false, 'never copied');
  assert.equal(check(run(), 'usb').lastAt, null);

  recordAudit(db, { userId: user, action: 'USB_BACKUP', entity: 'backup', now: '2026-08-15T11:59:00.000Z' });
  assert.equal(check(run(), 'usb').ok, false, 'a minute over a week');
  assert.equal(check(run(), 'usb').lastAt, '2026-08-15T11:59:00.000Z');

  recordAudit(db, { userId: user, action: 'USB_BACKUP', entity: 'backup', now: '2026-08-15T12:00:00.000Z' });
  assert.equal(check(run(), 'usb').ok, true, 'exactly a week is still fine');
  done();
});

test('a missing backup folder is red, not a crash', () => {
  const { db, backupDir, plentyOfDisk, done } = setUp();
  const result = healthChecks({ db, backupDir: join(backupDir, 'gone'), dataDir: backupDir, now: NOW, statfs: plentyOfDisk });
  assert.equal(check(result, 'backup').ok, false);
  done();
});

test('the disk goes red under 1 GB free', () => {
  const { db, backupDir, done } = setUp();
  backupAt(backupDir, 'pos-2026-08-22-1400.db', NOW);
  const withFree = (bytes) =>
    healthChecks({ db, backupDir, dataDir: backupDir, now: NOW, statfs: () => ({ bavail: bytes / 4096, bsize: 4096 }) });

  assert.equal(check(withFree(GB), 'disk').ok, true);
  assert.equal(check(withFree(GB - 4096), 'disk').ok, false);
  assert.equal(check(withFree(GB - 4096), 'disk').freeBytes, GB - 4096);
  done();
});

test('the clock goes red when it is behind something already recorded', () => {
  const { db, user, backupDir, plentyOfDisk, done } = setUp();
  backupAt(backupDir, 'pos-2026-08-22-1400.db', NOW);
  const run = () => healthChecks({ db, backupDir, dataDir: backupDir, now: NOW, statfs: plentyOfDisk });

  assert.equal(check(run(), 'clock').ok, true, 'nothing recorded yet');

  recordAudit(db, { userId: user, action: 'PRICE', entity: 'product', now: '2026-08-22T12:09:00.000Z' });
  assert.equal(check(run(), 'clock').ok, true, 'a few minutes either way is a clock being corrected, not a fault');

  db.prepare(
    "INSERT INTO sales (sale_number, user_id, datetime, total_cents, status) VALUES ('S1', ?, '2026-08-23T08:00:00.000Z', 100, 'COMPLETE')"
  ).run(user);
  assert.equal(check(run(), 'clock').ok, false, 'a sale from tomorrow means the clock is wrong now');
  assert.equal(check(run(), 'clock').latestAt, '2026-08-23T08:00:00.000Z');
  done();
});
