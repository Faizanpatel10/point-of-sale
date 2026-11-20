import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { backupPassphraseSet, saveBackupPassphrase, startBackupSchedule } from '../src/lib/backup.js';
import { isRefusal } from '../src/lib/refusal.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function place() {
  const directory = mkdtempSync(join(tmpdir(), 'pos-passphrase-'));
  const before = process.env.BACKUP_PASSPHRASE;
  delete process.env.BACKUP_PASSPHRASE;
  const envPath = join(directory, '.env');
  writeFileSync(envPath, 'PORT=3000\nBACKUP_PASSPHRASE=\n');
  return {
    directory,
    envPath,
    done: () => {
      if (before === undefined) delete process.env.BACKUP_PASSPHRASE;
      else process.env.BACKUP_PASSPHRASE = before;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('a saved passphrase goes into .env and is in use straight away', () => {
  const { envPath, done } = place();
  try {
    assert.equal(backupPassphraseSet(), false);
    saveBackupPassphrase(envPath, 'brown bread at seven');

    assert.equal(parse(readFileSync(envPath, 'utf8')).BACKUP_PASSPHRASE, 'brown bread at seven');
    assert.equal(process.env.BACKUP_PASSPHRASE, 'brown bread at seven');
    assert.equal(backupPassphraseSet(), true);
  } finally {
    done();
  }
});

test('a short passphrase is refused and nothing is written', () => {
  const { envPath, done } = place();
  try {
    assert.throws(() => saveBackupPassphrase(envPath, 'too short'), (error) => isRefusal(error, 'SHORT'));
    assert.equal(readFileSync(envPath, 'utf8'), 'PORT=3000\nBACKUP_PASSPHRASE=\n');
    assert.equal(backupPassphraseSet(), false);
  } finally {
    done();
  }
});

test('a passphrase already set is never replaced: earlier backups need it', () => {
  const { envPath, done } = place();
  try {
    saveBackupPassphrase(envPath, 'brown bread at seven');
    assert.throws(() => saveBackupPassphrase(envPath, 'a different sentence'), (error) => isRefusal(error, 'ALREADY_SET'));
    assert.equal(parse(readFileSync(envPath, 'utf8')).BACKUP_PASSPHRASE, 'brown bread at seven');
    assert.equal(process.env.BACKUP_PASSPHRASE, 'brown bread at seven');
  } finally {
    done();
  }
});

test('the schedule asks for the passphrase at every backup, so a new one needs no restart', () => {
  const { directory, done } = place();
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  // Someone is set up: a till with nobody on it takes no backup at all.
  createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  try {
    let passphrase = null;
    startBackupSchedule(db, join(directory, 'before'), { passphrase: () => passphrase })();
    passphrase = 'brown bread at seven';
    startBackupSchedule(db, join(directory, 'after'), { passphrase: () => passphrase })();

    assert.ok(readdirSync(join(directory, 'before'))[0].endsWith('.db'));
    assert.ok(readdirSync(join(directory, 'after'))[0].endsWith('.db.enc'));
  } finally {
    db.close();
    done();
  }
});
