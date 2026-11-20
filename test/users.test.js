import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { verifyPin } from '../src/lib/pin.js';
import {
  createUser,
  verifyManager,
  findUserByName,
  listUsers,
  setUserRole,
  setUserPin,
  setUserActive,
} from '../src/lib/users.js';
import { listAudit } from '../src/lib/audit.js';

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

  // A random hex hash contains "4917" somewhere about once in 500 runs, so
  // the check is that what is stored is a hash, not that it avoids four digits.
  const row = db.prepare('SELECT pin_hash, pin_salt FROM users').get();
  assert.notEqual(row.pin_hash, '4917');
  assert.notEqual(row.pin_salt, '4917');
  assert.equal(row.pin_hash.length, 128);
  assert.equal([...row.pin_hash].every((ch) => '0123456789abcdef'.includes(ch)), true);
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

test('two people cannot share a name, because the name is how they sign in', () => {
  const db = migrated();
  createUser(db, { name: 'Sipho', pin: '4917', role: 'cashier' });

  assert.throws(() => createUser(db, { name: ' sipho ', pin: '8302', role: 'cashier' }), /already/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  db.close();
});

test('the owner can change a role and a PIN, and both are in the audit log without the PIN', () => {
  const db = migrated();
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const sipho = createUser(db, { name: 'Sipho', pin: '8302', role: 'cashier' });

  setUserRole(db, { userId: sipho, role: 'manager', byUserId: owner });
  setUserPin(db, { userId: sipho, pin: '5729', byUserId: owner });

  assert.equal(verifyManager(db, 'Sipho', '5729'), sipho);
  assert.equal(verifyManager(db, 'Sipho', '8302'), null, 'the old PIN stops working');
  const log = listAudit(db).map((row) => row.action);
  assert.ok(log.includes('USER_ROLE'));
  assert.ok(log.includes('USER_PIN'));
  assert.doesNotMatch(JSON.stringify(listAudit(db)), /5729|8302/, 'no PIN in the log');
  db.close();
});

test('a retired user cannot sign in but stays on every sale they made', () => {
  const db = migrated();
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  const sipho = createUser(db, { name: 'Sipho', pin: '8302', role: 'cashier' });

  setUserActive(db, { userId: sipho, active: false, byUserId: owner });

  assert.equal(findUserByName(db, 'Sipho'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(sipho).n, 1, 'never deleted');
  assert.equal(listUsers(db).find((user) => user.id === sipho).active, 0);

  setUserActive(db, { userId: sipho, active: true, byUserId: owner });
  assert.equal(findUserByName(db, 'Sipho').id, sipho);
  db.close();
});

test('the shop is never left without an owner who can sign in', () => {
  const db = migrated();
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });

  assert.throws(() => setUserActive(db, { userId: owner, active: false, byUserId: owner }), /owner/);
  assert.throws(() => setUserRole(db, { userId: owner, role: 'manager', byUserId: owner }), /owner/);

  const second = createUser(db, { name: 'Faizan', pin: '8302', role: 'owner' });
  setUserRole(db, { userId: owner, role: 'manager', byUserId: second });
  assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(owner).role, 'manager');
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
