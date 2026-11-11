import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { backupDatabase } from '../src/lib/backup.js';
import { restoreDatabase } from '../src/lib/restore.js';
import { writeUsbBackup } from '../src/lib/usb-backup.js';
import { createUser } from '../src/lib/users.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// Migrations seed the shop's real categories. Only the rows these tests add are
// evidence of which day's file is in place.
const MARKS = new Set(['Yesterday', 'Today', 'Mid-sale']);

const nameLater = (db) =>
  db
    .prepare('SELECT name FROM categories ORDER BY name')
    .all()
    .map((row) => row.name)
    .filter((name) => MARKS.has(name));

// A shop that traded yesterday, was backed up, and then traded again today.
function shop() {
  const root = mkdtempSync(join(tmpdir(), 'pos-restore-'));
  const livePath = join(root, 'data', 'pos.db');
  const backups = join(root, 'backups');

  const db = openDatabase(livePath);
  migrate(db, MIGRATIONS);
  db.prepare('INSERT INTO categories (name) VALUES (?)').run('Yesterday');
  const backupPath = backupDatabase(db, backups, new Date(2026, 7, 21, 18, 30));
  db.prepare('INSERT INTO categories (name) VALUES (?)').run('Today');
  db.close();

  return {
    root,
    livePath,
    backups,
    backupPath,
    live: () => {
      const opened = openDatabase(livePath);
      const names = nameLater(opened);
      opened.close();
      return names;
    },
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('a restore brings back what the backup held', () => {
  const it = shop();

  try {
    assert.deepEqual(it.live(), ['Today', 'Yesterday'], 'before: both days');

    restoreDatabase({ backupPath: it.backupPath, livePath: it.livePath, safetyDirectory: it.backups });

    assert.deepEqual(it.live(), ['Yesterday'], 'after: the shop is back where the backup was');
  } finally {
    it.clean();
  }
});

// Restoring the wrong file at seven on a Saturday must not be the end of the
// day's takings. What is being replaced is copied out first.
test('what was there is copied out before it is replaced', () => {
  const it = shop();

  try {
    const { safetyCopy } = restoreDatabase({
      backupPath: it.backupPath,
      livePath: it.livePath,
      safetyDirectory: it.backups,
    });

    assert.ok(existsSync(safetyCopy), 'the copy is on disk');
    assert.match(safetyCopy, /before-restore/, 'and is named so nobody mistakes it for a routine backup');

    const saved = openDatabase(safetyCopy);
    const names = nameLater(saved);
    saved.close();
    assert.deepEqual(names, ['Today', 'Yesterday'], 'holding the sales the restore undid');
  } finally {
    it.clean();
  }
});

// The live database holds Yesterday and Today when the stick copy is taken,
// then a sale goes through. Restoring the stick undoes only that sale.
function sealedOnStick(it) {
  const db = openDatabase(it.livePath);
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const stick = join(it.root, 'stick');
  mkdirSync(stick);
  const sealed = writeUsbBackup(db, { targetDir: stick, passphrase: 'brown bread at seven', userId: owner });
  db.prepare('INSERT INTO categories (name) VALUES (?)').run('Mid-sale');
  db.close();
  return sealed;
}

test('a sealed USB backup restores with the passphrase', () => {
  const it = shop();

  try {
    const sealed = sealedOnStick(it);
    const { integrity, safetyCopy } = restoreDatabase({
      backupPath: sealed,
      passphrase: 'brown bread at seven',
      livePath: it.livePath,
      safetyDirectory: it.backups,
    });

    assert.deepEqual(it.live(), ['Today', 'Yesterday']);
    assert.equal(integrity, 'ok');
    assert.ok(existsSync(safetyCopy));
    assert.equal(
      readdirSync(it.backups).some((name) => name.endsWith('.db') && name.includes('restore-plain')),
      false,
      'the opened copy is not left lying around'
    );
  } finally {
    it.clean();
  }
});

// The safety copy holds every sale and customer just as an hourly backup does,
// so when backups are sealed it is sealed too, with the same passphrase.
test('with a sealing passphrase the safety copy is sealed, and restores with it', () => {
  const it = shop();

  try {
    const { safetyCopy } = restoreDatabase({
      backupPath: it.backupPath,
      livePath: it.livePath,
      safetyDirectory: it.backups,
      sealWith: 'correct horse battery',
    });

    assert.ok(safetyCopy.endsWith('.db.enc'), safetyCopy);
    assert.ok(existsSync(safetyCopy));
    assert.equal(
      readdirSync(it.backups).some((name) => name.startsWith('before-restore') && name.endsWith('.db')),
      false,
      'no plain copy left beside it'
    );

    restoreDatabase({
      backupPath: safetyCopy,
      passphrase: 'correct horse battery',
      livePath: it.livePath,
      safetyDirectory: join(it.root, 'second'),
    });
    assert.deepEqual(it.live(), ['Today', 'Yesterday'], 'the undone sales come back from it');
  } finally {
    it.clean();
  }
});

test('a sealed hourly backup restores with the BACKUP_PASSPHRASE it was sealed with', () => {
  const it = shop();

  try {
    const db = openDatabase(it.livePath);
    const sealed = backupDatabase(db, it.backups, new Date(2026, 7, 22, 9, 0), 'correct horse battery');
    db.prepare('INSERT INTO categories (name) VALUES (?)').run('Mid-sale');
    db.close();

    const { integrity } = restoreDatabase({
      backupPath: sealed,
      passphrase: 'correct horse battery',
      livePath: it.livePath,
      safetyDirectory: it.backups,
    });
    assert.equal(integrity, 'ok');
    assert.deepEqual(it.live(), ['Today', 'Yesterday']);
  } finally {
    it.clean();
  }
});

test('a sealed backup with the wrong passphrase, or none, is refused and the shop keeps what it has', () => {
  const it = shop();

  try {
    const sealed = sealedOnStick(it);
    const restore = (passphrase) =>
      restoreDatabase({ backupPath: sealed, passphrase, livePath: it.livePath, safetyDirectory: it.backups });

    assert.throws(() => restore('brown bread at eight'), /passphrase is wrong/);
    assert.throws(() => restore(undefined), /passphrase is wrong/);
    assert.deepEqual(it.live(), ['Mid-sale', 'Today', 'Yesterday']);
  } finally {
    it.clean();
  }
});

test('a backup that is not there is refused, and the shop keeps trading', () => {
  const it = shop();

  try {
    assert.throws(
      () => restoreDatabase({ backupPath: join(it.backups, 'no-such-file.db'), livePath: it.livePath, safetyDirectory: it.backups }),
      /no-such-file/
    );

    assert.deepEqual(it.live(), ['Today', 'Yesterday'], 'the live database was never touched');
  } finally {
    it.clean();
  }
});

test('a damaged backup is refused before anything is replaced', () => {
  const it = shop();

  try {
    const rubbish = join(it.backups, 'pos-2026-08-20-1200.db');
    writeFileSync(rubbish, 'this is not a database');

    assert.throws(
      () => restoreDatabase({ backupPath: rubbish, livePath: it.livePath, safetyDirectory: it.backups }),
      /not a database|damaged|encrypted/i
    );

    assert.deepEqual(it.live(), ['Today', 'Yesterday'], 'a bad file cannot cost the shop its data');
    assert.equal(
      readdirSync(it.backups).some((name) => name.includes('before-restore')),
      false,
      'and nothing was replaced, so no safety copy was needed'
    );
  } finally {
    it.clean();
  }
});

// The database runs in WAL mode. A write-ahead log left over from the old file
// describes pages that no longer exist in the restored one.
test('the old write-ahead log is not left behind to contradict the restored file', () => {
  const it = shop();

  try {
    // Reopening leaves a -wal beside the live database, as trading does.
    const opened = openDatabase(it.livePath);
    opened.prepare('INSERT INTO categories (name) VALUES (?)').run('Mid-sale');
    opened.close();
    writeFileSync(`${it.livePath}-wal`, 'stale log from the old database');

    restoreDatabase({ backupPath: it.backupPath, livePath: it.livePath, safetyDirectory: it.backups });

    assert.equal(existsSync(`${it.livePath}-wal`), false, 'the stale log is gone');
    assert.deepEqual(it.live(), ['Yesterday']);
  } finally {
    it.clean();
  }
});

test('the restored database is opened and checked before the restore is called done', () => {
  const it = shop();

  try {
    const result = restoreDatabase({
      backupPath: it.backupPath,
      livePath: it.livePath,
      safetyDirectory: it.backups,
    });

    assert.equal(result.integrity, 'ok', 'proven readable, not assumed');
    assert.ok(result.restoredFrom.endsWith('pos-2026-08-21-1830.db'), 'and says which file it came from');
  } finally {
    it.clean();
  }
});
