import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/lib/db.js';

test('database opens in WAL mode', () => {
  const db = openDatabase('data/test-db.db');
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  db.close();
});

test('database enforces foreign keys', () => {
  const db = openDatabase('data/test-db.db');
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  db.close();
});
