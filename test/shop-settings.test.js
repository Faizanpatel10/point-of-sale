import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { getSetting, getSettings, saveSettings, receiptColumns } from '../src/lib/settings.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function migrated() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

test('getSetting returns what is stored, and null for what is not', () => {
  const db = migrated();

  assert.equal(getSetting(db, 'adjustment_threshold_cents'), '2000');
  assert.equal(getSetting(db, 'shop_name'), null);
  db.close();
});

test('saveSettings writes new keys and overwrites existing ones', () => {
  const db = migrated();

  saveSettings(db, { shop_name: 'Mad Mo Spaza', vat_number: '4123456789' });
  saveSettings(db, { shop_name: 'Mo & Sons Spaza' });

  assert.equal(getSetting(db, 'shop_name'), 'Mo & Sons Spaza', 'overwritten, not duplicated');
  assert.equal(getSetting(db, 'vat_number'), '4123456789', 'and the other key survived');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'shop_name'").get().n,
    1
  );
  db.close();
});

test('saveSettings leaves settings it was not given alone', () => {
  const db = migrated();

  saveSettings(db, { shop_name: 'Mad Mo Spaza' });

  assert.equal(getSetting(db, 'adjustment_threshold_cents'), '2000');
  db.close();
});

test('getSettings hands back the shop details as one object', () => {
  const db = migrated();
  saveSettings(db, { shop_name: 'Mad Mo Spaza', shop_address: '12 Main Rd', vat_number: '4123456789' });

  const settings = getSettings(db);

  assert.equal(settings.shop_name, 'Mad Mo Spaza');
  assert.equal(settings.shop_address, '12 Main Rd');
  assert.equal(settings.vat_number, '4123456789');
  assert.equal(settings.receipt_paper_mm, '58', 'a sensible default until it is set');
  db.close();
});

test('paper width maps to the columns that fit on it', () => {
  // 58mm and 80mm are the two rolls a spaza would ever buy.
  assert.equal(receiptColumns('58'), 32);
  assert.equal(receiptColumns('80'), 48);
  assert.equal(receiptColumns(null), 32, 'unset falls back to the narrow roll');
  assert.equal(receiptColumns('nonsense'), 32, 'so does anything unrecognised');
});
