import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { migrateWithBackup } from '../src/lib/backup.js';
import { decryptBackup } from '../src/lib/usb-backup.js';

// A shop PC whose database is one migration behind: 001 has run, 002 is new.
function shopOneMigrationBehind() {
  const folder = mkdtempSync(join(tmpdir(), 'pos-upgrade-'));
  const migrations = join(folder, 'migrations');
  mkdirSync(migrations);
  writeFileSync(join(migrations, '001_old.sql'), 'CREATE TABLE old_things (id INTEGER)');
  const db = openDatabase(':memory:');
  migrate(db, migrations);
  db.prepare('INSERT INTO old_things (id) VALUES (7)').run();
  writeFileSync(join(migrations, '002_new.sql'), 'CREATE TABLE new_things (id INTEGER)');
  return { folder, migrations, db, backups: join(folder, 'backups') };
}

const tableNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);

test('a pending migration is preceded by a copy of the database as it was', () => {
  const { folder, migrations, db, backups } = shopOneMigrationBehind();
  try {
    migrateWithBackup(db, migrations, backups, null);

    const files = readdirSync(join(backups, 'pre-upgrade'));
    assert.equal(files.length, 1);
    const copy = new DatabaseSync(join(backups, 'pre-upgrade', files[0]), { readOnly: true });
    assert.deepEqual(copy.prepare('SELECT id FROM old_things').all().map((row) => row.id), [7]);
    assert.ok(!tableNames(copy).includes('new_things'), 'the copy was taken before the upgrade ran');
    copy.close();
    assert.ok(tableNames(db).includes('new_things'), 'and the upgrade then ran');
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('with a passphrase the copy is sealed and opens only with it', () => {
  const { folder, migrations, db, backups } = shopOneMigrationBehind();
  try {
    migrateWithBackup(db, migrations, backups, 'a long enough passphrase');

    const files = readdirSync(join(backups, 'pre-upgrade'));
    assert.equal(files.length, 1);
    assert.ok(files[0].endsWith('.enc'));
    const file = readFileSync(join(backups, 'pre-upgrade', files[0]));
    assert.ok(decryptBackup(file, 'a long enough passphrase').length > 0);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('nothing is copied when there is nothing to upgrade', () => {
  const { folder, migrations, db, backups } = shopOneMigrationBehind();
  try {
    migrate(db, migrations);
    migrateWithBackup(db, migrations, backups, null);

    assert.deepEqual(readdirSync(folder).sort(), ['migrations']);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a brand new database has nothing worth copying', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pos-upgrade-'));
  const migrations = join(folder, 'migrations');
  mkdirSync(migrations);
  writeFileSync(join(migrations, '001_old.sql'), 'CREATE TABLE old_things (id INTEGER)');
  const db = openDatabase(':memory:');
  try {
    migrateWithBackup(db, migrations, join(folder, 'backups'), null);

    assert.deepEqual(readdirSync(folder).sort(), ['migrations']);
    assert.ok(tableNames(db).includes('old_things'));
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('if the copy cannot be made the upgrade does not run', () => {
  const { folder, migrations, db } = shopOneMigrationBehind();
  try {
    // A file where the folder should be, so the copy has nowhere to go.
    const blocked = join(folder, 'blocked');
    writeFileSync(blocked, 'not a folder');

    assert.throws(() => migrateWithBackup(db, migrations, blocked, null));
    assert.ok(!tableNames(db).includes('new_things'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 1);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
