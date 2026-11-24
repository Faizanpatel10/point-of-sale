import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { setEnvValue } from '../src/lib/env-file.js';
import { isRefusal } from '../src/lib/refusal.js';

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'pos-env-'));
  return { path: join(directory, '.env'), done: () => rmSync(directory, { recursive: true, force: true }) };
}

test('an empty BACKUP_PASSPHRASE line is filled in and every other line is kept', () => {
  const { path, done } = folder();
  try {
    writeFileSync(path, 'PORT=3000\nDB_PATH=./data/pos.db\n# Seals the hourly backups.\nBACKUP_PASSPHRASE=\n');
    setEnvValue(path, 'BACKUP_PASSPHRASE', 'brown bread at seven');

    const text = readFileSync(path, 'utf8');
    assert.ok(text.startsWith('PORT=3000\nDB_PATH=./data/pos.db\n# Seals the hourly backups.\n'));
    assert.equal(text.split('\n').filter((line) => line.startsWith('BACKUP_PASSPHRASE=')).length, 1);
    assert.deepEqual(parse(text), { PORT: '3000', DB_PATH: './data/pos.db', BACKUP_PASSPHRASE: 'brown bread at seven' });
  } finally {
    done();
  }
});

test('a missing .env or a missing line is added to', () => {
  const { path, done } = folder();
  try {
    setEnvValue(path, 'BACKUP_PASSPHRASE', 'brown bread at seven');
    assert.equal(parse(readFileSync(path, 'utf8')).BACKUP_PASSPHRASE, 'brown bread at seven');

    writeFileSync(path, 'PORT=3000');
    setEnvValue(path, 'BACKUP_PASSPHRASE', 'brown bread at seven');
    assert.deepEqual(parse(readFileSync(path, 'utf8')), { PORT: '3000', BACKUP_PASSPHRASE: 'brown bread at seven' });
  } finally {
    done();
  }
});

test('awkward characters are read back exactly as typed', () => {
  const { path, done } = folder();
  try {
    for (const value of [
      'hash # in the middle',
      "it's Mo's spaza shop",
      'say "hello" twice now',
      'both \' and " in here',
      'dollar $HOME and back\\slash\\n',
      '  spaces at both ends  ',
    ]) {
      setEnvValue(path, 'BACKUP_PASSPHRASE', value);
      assert.equal(parse(readFileSync(path, 'utf8')).BACKUP_PASSPHRASE, value, value);
    }
  } finally {
    done();
  }
});

test('a value that cannot be written safely is refused and the file is untouched', () => {
  const { path, done } = folder();
  try {
    writeFileSync(path, 'PORT=3000\n');
    for (const value of ['two\nlines', "all ' three \" kinds `"]) {
      assert.throws(() => setEnvValue(path, 'BACKUP_PASSPHRASE', value), (error) => isRefusal(error, 'BAD_VALUE'));
    }
    assert.equal(readFileSync(path, 'utf8'), 'PORT=3000\n');
  } finally {
    done();
  }
});

test('the .env file is written readable only by its owner on POSIX systems', () => {
  if (process.platform === 'win32') return;
  const { path, done } = folder();
  try {
    setEnvValue(path, 'BACKUP_PASSPHRASE', 'brown bread at seven');
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally {
    done();
  }
});
