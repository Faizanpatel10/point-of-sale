import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { backupFileName, startBackupSchedule, sealingPassphrase } from '../src/lib/backup.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const HOUR = 60 * 60 * 1000;

function workspace({ nobody = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'pos-schedule-'));
  const db = openDatabase(join(directory, 'data', 'pos.db'));
  migrate(db, MIGRATIONS);
  if (!nobody) createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });

  return {
    db,
    backups: join(directory, 'backups'),
    taken: () => (existsSync(join(directory, 'backups')) ? readdirSync(join(directory, 'backups')).sort() : []),
    clean: () => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

// A backup nobody remembers to take is not a backup. The shop must not have to
// think about it, so the first one happens as the till opens.
test('a backup is taken the moment the till starts', () => {
  const shop = workspace();

  try {
    const stop = startBackupSchedule(shop.db, shop.backups);
    stop();

    assert.equal(shop.taken().length, 1, 'one backup, without anybody asking');
  } finally {
    shop.clean();
  }
});

// The passphrase that seals backups is chosen on the setup page, so a till
// nobody is set up on could only write a plain copy, of nothing. The health
// light treats any plain copy as a leak until a person removes the file, which
// left every new shop with a red light from its first minute.
test('a till with nobody set up on it takes no backup', () => {
  const shop = workspace({ nobody: true });
  const problems = [];

  try {
    startBackupSchedule(shop.db, shop.backups, { onError: (error) => problems.push(error) })();

    assert.deepEqual(problems, []);
    assert.deepEqual(shop.taken(), [], 'nothing to lose yet, and nothing to seal it with');
  } finally {
    shop.clean();
  }
});

test('and another one every hour the till stays open', () => {
  const shop = workspace();
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: new Date(2026, 7, 22, 9, 0) });

  try {
    const stop = startBackupSchedule(shop.db, shop.backups);
    // An hour at a time: the mocked clock jumps to the end of a tick before the
    // callbacks due inside it run, so one big jump would look like one hour.
    mock.timers.tick(HOUR);
    mock.timers.tick(HOUR);
    mock.timers.tick(HOUR);
    stop();

    assert.deepEqual(
      shop.taken(),
      ['pos-2026-08-22-0900.db', 'pos-2026-08-22-1000.db', 'pos-2026-08-22-1100.db', 'pos-2026-08-22-1200.db'],
      'the opening one and one an hour after'
    );
  } finally {
    mock.timers.reset();
    shop.clean();
  }
});

test('stopping the schedule stops the backups', () => {
  const shop = workspace();
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: new Date(2026, 7, 22, 9, 0) });

  try {
    const stop = startBackupSchedule(shop.db, shop.backups);
    stop();
    mock.timers.tick(5 * HOUR);

    assert.equal(shop.taken().length, 1, 'nothing arrives after the till is closed');
  } finally {
    mock.timers.reset();
    shop.clean();
  }
});

// The shop restarts the PC, changes its mind, restarts again. Two startups in
// the same minute want the same filename, and VACUUM INTO refuses to write over
// a file that is already there.
test('starting twice in the same minute is not an error', () => {
  const shop = workspace();
  const problems = [];

  try {
    startBackupSchedule(shop.db, shop.backups, { onError: (error) => problems.push(error) })();
    startBackupSchedule(shop.db, shop.backups, { onError: (error) => problems.push(error) })();

    assert.deepEqual(problems, [], 'the second start complains about nothing');
    assert.equal(shop.taken().length, 1, 'the minute already has a backup of the same data');
  } finally {
    shop.clean();
  }
});

test('given the passphrase, every scheduled backup is sealed, and a second start that minute is still fine', () => {
  const shop = workspace();
  const problems = [];
  const options = { passphrase: () => 'correct horse battery', onError: (error) => problems.push(error) };

  try {
    startBackupSchedule(shop.db, shop.backups, options)();
    startBackupSchedule(shop.db, shop.backups, options)();

    assert.deepEqual(problems, []);
    assert.equal(shop.taken().length, 1);
    assert.ok(shop.taken()[0].endsWith('.db.enc'));
  } finally {
    shop.clean();
  }
});

test('a BACKUP_PASSPHRASE shorter than 12 characters is not used, and says so', () => {
  const said = [];
  assert.equal(sealingPassphrase('long enough phrase', (line) => said.push(line)), 'long enough phrase');
  assert.equal(sealingPassphrase(undefined, (line) => said.push(line)), null);
  assert.equal(sealingPassphrase('', (line) => said.push(line)), null);
  assert.deepEqual(said, [], 'unset is the health light\'s to report, not the log\'s');

  assert.equal(sealingPassphrase('short', (line) => said.push(line)), null);
  assert.equal(said.length, 1);
  assert.match(said[0], /BACKUP_PASSPHRASE.*12 characters/);
});

// A full disk, a USB stick pulled out, a folder gone read-only. None of that is
// allowed to stop a cashier taking money for bread.
test('a backup that cannot be written does not stop the till', () => {
  const shop = workspace();
  const problems = [];

  try {
    // A file where the backups folder should be: nothing can be written inside it.
    writeFileSync(shop.backups, 'not a folder');

    const stop = startBackupSchedule(shop.db, shop.backups, { onError: (error) => problems.push(error) });
    stop();

    assert.equal(problems.length, 1, 'the trouble is reported');
    assert.ok(problems[0] instanceof Error, 'and reported as the error it was');
  } finally {
    shop.clean();
  }
});

test('the hourly name changes with the hour, so backups never overwrite', () => {
  assert.equal(backupFileName(new Date(2026, 7, 22, 9, 0)), 'pos-2026-08-22-0900.db');
  assert.equal(backupFileName(new Date(2026, 7, 22, 10, 0)), 'pos-2026-08-22-1000.db');
});
