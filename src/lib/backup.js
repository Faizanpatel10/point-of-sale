import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptBackup, MIN_PASSPHRASE } from './usb-backup.js';
import { setEnvValue } from './env-file.js';
import { migrate } from './migrate.js';
import { Refusal } from './refusal.js';
import { t } from './strings.js';

const HOURLY = 60 * 60 * 1000;

const pad = (value) => String(value).padStart(2, '0');

// Local time, not UTC: the name is read off the folder by someone standing in
// the shop, comparing it against the clock on the wall.
export function backupFileName(date) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}`;

  return `pos-${day}-${time}.db`;
}

// VACUUM INTO, not a file copy. The database runs in WAL mode, so committed
// rows can still be sitting in pos.db-wal and a copy of pos.db alone would
// arrive missing the most recent sales. SQLite writes one consistent file, and
// it stays safe if the till is in use while the backup runs.
export function vacuumInto(db, path) {
  db.prepare('VACUUM INTO ?').run(path);

  return path;
}

// With a passphrase the copy is sealed the same way as a USB copy, and the
// plain file exists only in a temporary folder for as long as sealing takes.
// Without one it is written plain, and the health light says so.
export function backupDatabase(db, directory, now = new Date(), passphrase = null) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, backupFileName(now));
  if (!passphrase) return vacuumInto(db, path);

  const work = mkdtempSync(join(tmpdir(), 'pos-backup-'));
  let plain;
  try {
    plain = readFileSync(vacuumInto(db, join(work, 'plain.db')));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const sealedPath = `${path}.enc`;
  writeFileSync(`${sealedPath}.part`, encryptBackup(plain, passphrase));
  renameSync(`${sealedPath}.part`, sealedPath);
  return sealedPath;
}

// A migration cannot be undone, so an upgrade of a database that holds a
// shop's sales is preceded by a copy of it as it stands. The copy goes in its
// own folder so the hourly schedule and the health light never mistake it for
// one of theirs. If it cannot be made the upgrade does
// not run, and the till does not start on a half-known state.
export function migrateWithBackup(db, directory, backupDirectory, passphrase) {
  migrate(db, directory, {
    beforeUpgrade: () => backupDatabase(db, join(backupDirectory, 'pre-upgrade'), new Date(), passphrase),
  });
}

// The last scheduled backup that failed, per backup folder, until the next
// one succeeds. The health light reads it, so a failure shows the same hour
// rather than once the last good backup is two hours old.
const failures = new Map();

export const lastBackupFailure = (directory) => failures.get(directory) ?? null;

// The passphrase from .env, if it is long enough to seal with. One that is set
// but too short is not quietly used: the log says why it was set aside.
export function sealingPassphrase(raw, log = console.error) {
  const passphrase = String(raw ?? '');
  if (passphrase === '') return null;
  if (passphrase.length < MIN_PASSPHRASE) {
    log(`BACKUP_PASSPHRASE is shorter than ${MIN_PASSPHRASE} characters, so backups are not being encrypted.`);
    return null;
  }
  return passphrase;
}

export const backupPassphraseSet = () => sealingPassphrase(process.env.BACKUP_PASSPHRASE, () => {}) !== null;

// Set once, from the setup page or the Backup screen. Never replaced: every
// backup sealed so far opens only with the passphrase it was sealed with.
export function saveBackupPassphrase(envPath, passphrase) {
  if (backupPassphraseSet()) throw new Refusal('ALREADY_SET', t('backupPass.locked'));
  if (passphrase.length < MIN_PASSPHRASE) throw new Refusal('SHORT', t('usb.short'));
  setEnvValue(envPath, 'BACKUP_PASSPHRASE', passphrase);
  process.env.BACKUP_PASSPHRASE = passphrase;
}

// A backup the shop has to remember to take is not a backup. One goes out as
// the till opens and one an hour after that, for as long as it stays open.
// The passphrase is asked for at every backup, so one set while the till is
// open is used from the next backup on.
export function startBackupSchedule(db, directory, { everyMs = HOURLY, onError = console.error, passphrase = () => null } = {}) {
  const take = () => {
    try {
      // A till nobody is set up on has nothing to lose, and its passphrase is
      // only chosen on the setup page. A copy taken now could only be plain,
      // and one plain file keeps the light red until a person removes it.
      // Setup takes the first backup itself.
      if (!db.prepare('SELECT 1 FROM users').get()) return;
      // The name is per minute, so a restart inside the same minute wants a
      // file that already exists. VACUUM INTO will not write over one, and it
      // would hold the same data anyway.
      const name = join(directory, backupFileName(new Date()));
      if (!existsSync(name) && !existsSync(`${name}.enc`)) backupDatabase(db, directory, new Date(), passphrase());
      failures.delete(directory);
    } catch (error) {
      // A full disk, a folder gone read-only, a USB stick pulled out. None of
      // that may stop a cashier taking money for bread.
      failures.set(directory, { at: new Date().toISOString(), message: error.message });
      onError(error);
    }
  };

  take();
  const timer = setInterval(take, everyMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
