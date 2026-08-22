import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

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

export function backupDatabase(db, directory, now = new Date()) {
  mkdirSync(directory, { recursive: true });

  return vacuumInto(db, join(directory, backupFileName(now)));
}

// A backup the shop has to remember to take is not a backup. One goes out as
// the till opens and one an hour after that, for as long as it stays open.
export function startBackupSchedule(db, directory, { everyMs = HOURLY, onError = console.error } = {}) {
  const take = () => {
    try {
      // The name is per minute, so a restart inside the same minute wants a
      // file that already exists. VACUUM INTO will not write over one, and it
      // would hold the same data anyway.
      if (existsSync(join(directory, backupFileName(new Date())))) return;

      backupDatabase(db, directory);
    } catch (error) {
      // A full disk, a folder gone read-only, a USB stick pulled out. None of
      // that may stop a cashier taking money for bread.
      onError(error);
    }
  };

  take();
  const timer = setInterval(take, everyMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
