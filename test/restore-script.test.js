import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { writeUsbBackup } from '../src/lib/usb-backup.js';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'restore-db.mjs');
const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// Run from a scratch folder so the safety copy lands there, not in the
// repository's own backups folder.
const run = (root, dbPath, input, ...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    env: { ...process.env, DB_PATH: dbPath, BACKUP_PASSPHRASE: 'correct horse battery' },
    input,
    encoding: 'utf8',
  });

test('the restore script asks for the passphrase of a sealed USB backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-restore-script-'));
  const dbPath = join(root, 'pos.db');

  try {
    const db = openDatabase(dbPath);
    migrate(db, MIGRATIONS);
    const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
    mkdirSync(join(root, 'stick'));
    const sealed = writeUsbBackup(db, { targetDir: join(root, 'stick'), passphrase: 'brown bread at seven', userId: owner });
    db.prepare('INSERT INTO categories (name) VALUES (?)').run('After the backup');
    db.close();

    const wrong = run(root, dbPath, 'brown bread at eight\n', sealed);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stdout + wrong.stderr, /Passphrase/);
    assert.match(wrong.stderr, /passphrase is wrong/);

    const right = run(root, dbPath, 'brown bread at seven\n', sealed);
    assert.equal(right.status, 0, right.stderr);
    assert.doesNotMatch(right.stdout, /brown bread/, 'the passphrase is not printed back');
    const savedLine = right.stdout.split('\n').find((line) => line.startsWith('What was there before')) ?? '';
    assert.ok(savedLine.trim().endsWith('.db.enc'), `sealed with BACKUP_PASSPHRASE: ${savedLine}`);

    const restored = openDatabase(dbPath);
    assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'After the backup'").get().n, 0);
    restored.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a missing sealed backup is refused before a passphrase is asked', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-restore-missing-'));
  const dbPath = join(root, 'pos.db');

  try {
    const db = openDatabase(dbPath);
    migrate(db, MIGRATIONS);
    db.close();

    const missing = run(root, dbPath, 'correct horse battery\n', join(root, 'no-such.db.enc'));
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /There is no backup at/);
    assert.doesNotMatch(missing.stdout + missing.stderr, /Passphrase for the backup/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
