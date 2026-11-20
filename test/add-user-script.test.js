import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';

const ROOT = join(import.meta.dirname, '..');

const run = (dbPath, args, input = '') =>
  spawnSync(process.execPath, ['scripts/add-user.mjs', ...args], {
    cwd: ROOT,
    env: { ...process.env, DB_PATH: dbPath },
    encoding: 'utf8',
    input,
  });

const users = (dbPath) => {
  const db = openDatabase(dbPath);
  const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  db.close();
  return n;
};

test('the add-user script asks for the PIN, refuses an obvious one and accepts a good one', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-add-user-'));
  const dbPath = join(root, 'shop.db');

  try {
    const obvious = run(dbPath, ['Ayesha', 'owner'], '1234\n1234\n');
    assert.equal(obvious.status, 1);
    assert.match(obvious.stderr, /too easy/);

    const mismatched = run(dbPath, ['Ayesha', 'owner'], '4917\n4918\n');
    assert.equal(mismatched.status, 1);
    assert.match(mismatched.stderr, /did not match/);

    const good = run(dbPath, ['Ayesha', 'owner'], '4917\n4917\n');
    assert.equal(good.status, 0, good.stderr);
    assert.doesNotMatch(good.stdout, /4917/, 'the PIN is not echoed');
    assert.equal(users(dbPath), 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A PIN typed on the command line is kept in plain text in the shell's
// history file, where the next person at the PC can read it.
test('the add-user script refuses a PIN given on the command line', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-add-user-'));
  const dbPath = join(root, 'shop.db');

  try {
    const refused = run(dbPath, ['Ayesha', '4917', 'owner']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /command line/);
    assert.equal(existsSync(dbPath), false, 'stopped before anything was written');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
