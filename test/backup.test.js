import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { backupFileName, backupDatabase } from '../src/lib/backup.js';
import { decryptBackup } from '../src/lib/usb-backup.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), 'pos-backup-'));
  return { directory, clean: () => rmSync(directory, { recursive: true, force: true }) };
}

const PASSPHRASE = 'correct horse battery';

// The hourly copies hold every customer's name, phone and debt, and every
// PIN hash. Sealed, a copy lifted off the PC is useless without the passphrase.
test('with a passphrase the backup is sealed, and nothing plain is left beside it', () => {
  const { directory, clean } = workspace();

  try {
    const db = openDatabase(':memory:');
    migrate(db, MIGRATIONS);
    db.prepare('INSERT INTO categories (name) VALUES (?)').run('Thandi owes the shop');

    const path = backupDatabase(db, join(directory, 'backups'), new Date(2026, 7, 3, 9, 5), PASSPHRASE);
    db.close();

    assert.equal(path, join(directory, 'backups', 'pos-2026-08-03-0905.db.enc'));
    assert.deepEqual(readdirSync(join(directory, 'backups')), ['pos-2026-08-03-0905.db.enc']);
    const sealed = readFileSync(path);
    assert.equal(sealed.includes('Thandi owes the shop'), false, 'not readable without the passphrase');

    const opened = join(directory, 'opened.db');
    writeFileSync(opened, decryptBackup(sealed, PASSPHRASE));
    const restored = openDatabase(opened);
    assert.ok(restored.prepare("SELECT 1 FROM categories WHERE name = 'Thandi owes the shop'").get());
    restored.close();
  } finally {
    clean();
  }
});

test('the backup file is named for the minute it was taken', () => {
  // Single digit month, day, hour and minute: unpadded they would sort wrong
  // in the folder and read as a different time.
  assert.equal(backupFileName(new Date(2026, 7, 3, 9, 5)), 'pos-2026-08-03-0905.db');
  assert.equal(backupFileName(new Date(2026, 11, 25, 23, 59)), 'pos-2026-12-25-2359.db');
});

test('the backup holds data that is still only in the write-ahead log', () => {
  const { directory, clean } = workspace();

  try {
    const db = openDatabase(join(directory, 'data', 'pos.db'));
    migrate(db, MIGRATIONS);
    // Written and committed, but never checkpointed: this row lives in the -wal
    // file, so a plain copy of pos.db would not contain it.
    db.prepare('INSERT INTO categories (name) VALUES (?)').run('Only in the WAL');

    const path = backupDatabase(db, join(directory, 'backups'));
    db.close();

    assert.ok(existsSync(path), 'the backup file exists');
    const restored = openDatabase(path);
    const row = restored
      .prepare('SELECT name FROM categories WHERE name = ?')
      .get('Only in the WAL');
    restored.close();
    assert.deepEqual(row, { name: 'Only in the WAL' }, 'the committed row survived the backup');
  } finally {
    clean();
  }
});

test('backupDatabase creates the backups directory if it is missing', () => {
  const { directory, clean } = workspace();

  try {
    const db = openDatabase(join(directory, 'data', 'pos.db'));
    migrate(db, MIGRATIONS);
    const target = join(directory, 'backups');
    assert.equal(existsSync(target), false, 'nothing there to begin with');

    const path = backupDatabase(db, target);
    db.close();

    assert.ok(existsSync(path), 'a first backup does not need the folder made by hand');
  } finally {
    clean();
  }
});
