import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { verifyPin } from '../src/lib/pin.js';
import { createUser, verifyManager } from '../src/lib/users.js';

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

// A manager standing over a till with a queue behind them types their name in
// whatever case the keyboard is in. Refusing "mo" for "Mo" does not protect
// anything: it just stops corrections being made, and a manager who cannot
// authorise a void ends up handing their PIN to the cashier instead.
test('the manager name is taken however it is typed', () => {
  const db = migrated();
  const id = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });

  for (const typed of ['Mo', 'mo', 'MO', ' Mo ', 'mO ']) {
    assert.equal(verifyManager(db, typed, '9999'), id, `${JSON.stringify(typed)} is the same person`);
  }
  db.close();
});

test('a forgiving name still forgives nothing else', () => {
  const db = migrated();
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });

  assert.equal(verifyManager(db, 'mo', '0000'), null, 'the PIN still has to be right');
  assert.equal(verifyManager(db, 'suraya', '1111'), null, 'a cashier still cannot authorise');
  assert.equal(verifyManager(db, 'nobody', '9999'), null, 'a name nobody has is still nobody');
  assert.equal(verifyManager(db, '   ', '9999'), null, 'an empty box matches no one');
  db.close();
});
