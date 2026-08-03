import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { verifyPin } from '../src/lib/pin.js';
import { createUser } from '../src/lib/users.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function migrated() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

test('createUser stores a user who can be verified by PIN', () => {
  const db = migrated();

  const id = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });

  const row = db.prepare('SELECT name, role, active, pin_hash, pin_salt FROM users WHERE id = ?').get(id);
  assert.equal(row.name, 'Ayesha');
  assert.equal(row.role, 'owner');
  assert.equal(row.active, 1);
  assert.equal(verifyPin('4917', row.pin_hash, row.pin_salt), true);
  db.close();
});

test('the PIN is never stored in plain text', () => {
  const db = migrated();

  createUser(db, { name: 'Ayesha', pin: '4917', role: 'cashier' });

  const row = db.prepare('SELECT pin_hash, pin_salt FROM users').get();
  assert.doesNotMatch(row.pin_hash, /4917/);
  assert.doesNotMatch(row.pin_salt, /4917/);
  db.close();
});

test('two users with the same PIN get different hashes', () => {
  const db = migrated();

  createUser(db, { name: 'Ayesha', pin: '4917', role: 'cashier' });
  createUser(db, { name: 'Suraya', pin: '4917', role: 'cashier' });

  const [first, second] = db.prepare('SELECT pin_hash, pin_salt FROM users ORDER BY id').all();
  assert.notEqual(first.pin_salt, second.pin_salt, 'each user gets their own salt');
  assert.notEqual(first.pin_hash, second.pin_hash, 'so identical PINs do not look identical');
  db.close();
});

test('createUser refuses a role the schema does not allow', () => {
  const db = migrated();

  assert.throws(
    () => createUser(db, { name: 'Ayesha', pin: '4917', role: 'wizard' }),
    /CHECK constraint failed/
  );
  db.close();
});
