import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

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
export function backupDatabase(db, directory, now = new Date()) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, backupFileName(now));

  db.prepare('VACUUM INTO ?').run(path);

  return path;
}
