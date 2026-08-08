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

test('the till settings hold the adjustment threshold and no surcharge rate', () => {
  const db = migrated();

  assert.equal(settingOf(db, 'adjustment_threshold_cents'), '2000');
  // Seeded by 009, removed by 010: card surcharging is prohibited in South
  // Africa (PASA rules, the scheme rules, CPA s23), so no rate may exist for
  // anything to read.
  assert.equal(settingOf(db, 'card_surcharge_percent'), undefined);
  db.close();
});

test('the threshold is stored as a whole number, never a decimal', () => {
  const db = migrated();

  // A value written as "2000.0" would be read with float arithmetic the first
  // time somebody needed it as a number.
  const threshold = settingOf(db, 'adjustment_threshold_cents');
  assert.doesNotMatch(threshold, /[.,]/, 'no decimal point in the stored value');
  assert.match(threshold, /^\d+$/);
  db.close();
});

// Settings arrive as TEXT. CAST does the conversion inside SQLite so no
// JavaScript number parsing touches a value that feeds money arithmetic.
test('a seeded setting can be read back as an integer', () => {
  const db = migrated();

  const threshold = db
    .prepare('SELECT CAST(value AS INTEGER) AS value FROM settings WHERE key = ?')
    .get('adjustment_threshold_cents').value;

  assert.equal(threshold, 2000);
  assert.equal(typeof threshold, 'number');
  db.close();
});
