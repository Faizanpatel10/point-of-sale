import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'migrations');

test('migrate creates schema_migrations on an empty database', () => {
  const db = openDatabase(':memory:');
  migrate(db, FIXTURES);
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  assert.ok(table);
  db.close();
});

test('migrate applies each file only once', () => {
  const db = openDatabase(':memory:');
  migrate(db, FIXTURES);
  migrate(db, FIXTURES);
  const applied = db.prepare('SELECT name FROM schema_migrations').all();
  assert.deepEqual(applied, [{ name: '001_create_widgets.sql' }]);
  db.close();
});
