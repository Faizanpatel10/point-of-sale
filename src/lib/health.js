import { readdirSync, statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { lastBackupFailure } from './backup.js';

const BACKUP_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const USB_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DISK_MIN_FREE_BYTES = 1024 * 1024 * 1024;
// A clock nudged back by a few minutes is Windows correcting itself. A flat
// motherboard battery puts it back by days or years.
const CLOCK_GRACE_MS = 10 * 60 * 1000;

// A folder not made yet just means no backup. Any other failure to read it
// is reported with its reason, because the fix is different.
function newestBackup(backupDir) {
  let names;
  try {
    names = readdirSync(backupDir);
  } catch (error) {
    if (error.code === 'ENOENT') return { ms: null, readError: null, unencrypted: false };
    return { ms: null, readError: error.message, unencrypted: false };
  }
  // The names sort by time (pos-YYYY-MM-DD-HHmm.db, sealed ones .db.enc), so
  // only the newest is looked at. A year of hourly backups is thousands of
  // files, and this runs every time the till screen is drawn.
  const newest = names
    .filter((name) => name.startsWith('pos-') && (name.endsWith('.db') || name.endsWith('.db.enc')))
    .sort()
    .at(-1);
  // Any plain copy is the whole database for anyone who opens the folder,
  // however old, and nothing deletes it. Only a person removing it clears this.
  const unencrypted = names.some(
    (name) => (name.startsWith('pos-') || name.startsWith('before-restore-')) && name.endsWith('.db')
  );
  if (newest === undefined) return { ms: null, readError: null, unencrypted };
  return { ms: statSync(join(backupDir, newest)).mtimeMs, readError: null, unencrypted };
}

function latestRecorded(db) {
  return db
    .prepare(
      `SELECT MAX(at) AS latest FROM (
         SELECT MAX(datetime) AS at FROM sales
         UNION ALL SELECT MAX(datetime) FROM audit_log
         UNION ALL SELECT MAX(datetime) FROM stock_movements
         UNION ALL SELECT MAX(datetime) FROM refunds
         UNION ALL SELECT MAX(opened_at) FROM shifts
       )`
    )
    .get().latest;
}

// Everything here is read off this PC: no network, so it works with the
// internet down and costs the till nothing to render.
export function healthChecks({ db, backupDir, dataDir, now = new Date(), statfs = statfsSync }) {
  const { ms: backupMs, readError, unencrypted } = newestBackup(backupDir);
  const failure = lastBackupFailure(backupDir);
  const backup = {
    key: 'backup',
    ok: failure === null && !unencrypted && backupMs !== null && now.getTime() - backupMs <= BACKUP_MAX_AGE_MS,
    lastAt: backupMs === null ? null : new Date(backupMs).toISOString(),
    readError,
    failure,
    unencrypted,
  };

  // The hourly backups sit on this PC, so a stolen or burnt PC takes them
  // too. The copy on the stick is the one that survives that.
  const usbAt = db.prepare("SELECT MAX(datetime) AS at FROM audit_log WHERE action = 'USB_BACKUP'").get().at;
  const usb = {
    key: 'usb',
    ok: usbAt !== null && now.getTime() - new Date(usbAt).getTime() <= USB_MAX_AGE_MS,
    lastAt: usbAt,
  };

  const disk = statfs(dataDir);
  const freeBytes = disk.bavail * disk.bsize;
  const space = { key: 'disk', ok: freeBytes >= DISK_MIN_FREE_BYTES, freeBytes };

  const latestAt = latestRecorded(db);
  const clock = {
    key: 'clock',
    ok: latestAt === null || new Date(latestAt).getTime() - now.getTime() <= CLOCK_GRACE_MS,
    latestAt,
  };

  const checks = [backup, usb, space, clock];
  return { ok: checks.every((item) => item.ok), checks };
}
