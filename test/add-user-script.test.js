import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';

const ROOT = join(import.meta.dirname, '..');

const run = (dbPath, ...args) =>
  spawnSync(process.execPath, ['scripts/add-user.mjs', ...args], {
    cwd: ROOT,
    env: { ...process.env, DB_PATH: dbPath },
    encoding: 'utf8',
  });

test('the add-user script refuses an obvious PIN and accepts a good one', () => {
  const root = mkdtempSync(join(tmpdir(), 'pos-add-user-'));
  const dbPath = join(root, 'shop.db');

  try {
    const obvious = run(dbPath, 'Ayesha', '1234', 'owner');
    assert.equal(obvious.status, 1);
    assert.match(obvious.stderr, /too easy/);

    const good = run(dbPath, 'Ayesha', '4917', 'owner');
    assert.equal(good.status, 0, good.stderr);
    assert.doesNotMatch(good.stdout, /4917/, 'the PIN is not echoed');

    const db = openDatabase(dbPath);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
