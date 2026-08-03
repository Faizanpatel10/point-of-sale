import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function migrated() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

const settingOf = (db, key) =>
  db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;

test('the till settings are seeded', () => {
  const db = migrated();

  assert.equal(settingOf(db, 'card_surcharge_percent'), '3');
  assert.equal(settingOf(db, 'adjustment_threshold_cents'), '2000');
  db.close();
});

test('the surcharge rate is stored as a whole number, never a decimal', () => {
  const db = migrated();

  // A rate written as "3.0" or "0.03" would be read with float arithmetic the
  // first time somebody needed it as a number.
  const rate = settingOf(db, 'card_surcharge_percent');
  assert.doesNotMatch(rate, /[.,]/, 'no decimal point in the stored rate');
  assert.match(rate, /^\d+$/);
  db.close();
});

// Settings arrive as TEXT. CAST does the conversion inside SQLite so no
// JavaScript number parsing touches a value that feeds money arithmetic.
test('a seeded setting can be read back as an integer', () => {
  const db = migrated();

  const rate = db
    .prepare('SELECT CAST(value AS INTEGER) AS value FROM settings WHERE key = ?')
    .get('card_surcharge_percent').value;

  assert.equal(rate, 3);
  assert.equal(typeof rate, 'number');
  db.close();
});
