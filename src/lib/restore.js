import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './db.js';
import { vacuumInto } from './backup.js';
import { decryptBackup, encryptBackup } from './usb-backup.js';

const pad = (value) => String(value).padStart(2, '0');

// Seconds, unlike a routine backup: restoring the wrong file and immediately
// restoring the right one happens inside the same minute, and the second
// attempt must not be blocked by the first attempt's safety copy.
function safetyFileName(date) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}-${pad(date.getSeconds())}`;

  return `before-restore-${day}-${time}.db`;
}

function integrityOf(path) {
  const db = new Database(path, { readonly: true });

  try {
    return db.pragma('integrity_check', { simple: true });
  } finally {
    db.close();
  }
}

// Putting a backup back. Run with the till closed: the file underneath a
// running app cannot be replaced.
//
// The order matters. The backup is proved readable first, so a damaged file
// cannot cost the shop what it still has. Then what is about to be replaced is
// copied out, because the file chosen under pressure at closing time is not
// always the right one. Only then is anything overwritten.
//
// sealWith is BACKUP_PASSPHRASE: the safety copy holds the same sales and
// customers as an hourly backup, so it is sealed whenever those are.
export function restoreDatabase({ backupPath, passphrase, livePath, safetyDirectory, sealWith = null, now = new Date() }) {
  if (!existsSync(backupPath)) {
    throw new Error(`There is no backup at ${backupPath}`);
  }
  if (!backupPath.endsWith('.enc')) return restorePlain({ backupPath, livePath, safetyDirectory, sealWith, now });

  // A sealed USB copy is opened into a temporary file on this PC, restored
  // from exactly as a plain backup is, and the opened copy removed after.
  const work = mkdtempSync(join(tmpdir(), 'pos-restore-'));
  try {
    const plainPath = join(work, 'restore-plain.db');
    writeFileSync(plainPath, decryptBackup(readFileSync(backupPath), passphrase));
    return { ...restorePlain({ backupPath: plainPath, livePath, safetyDirectory, sealWith, now }), restoredFrom: backupPath };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// The plain copy only ever exists in a temporary folder when it is sealed.
function copyOut(live, safetyDirectory, now, sealWith) {
  const path = join(safetyDirectory, safetyFileName(now));
  if (!sealWith) return vacuumInto(live, path);

  const work = mkdtempSync(join(tmpdir(), 'pos-safety-'));
  try {
    const plain = readFileSync(vacuumInto(live, join(work, 'plain.db')));
    writeFileSync(`${path}.enc`, encryptBackup(plain, sealWith));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return `${path}.enc`;
}

function restorePlain({ backupPath, livePath, safetyDirectory, sealWith, now }) {
  const backupIntegrity = integrityOf(backupPath);
  if (backupIntegrity !== 'ok') {
    throw new Error(`That backup is damaged and was not used: ${backupIntegrity}`);
  }

  let safetyCopy = null;
  if (existsSync(livePath)) {
    mkdirSync(safetyDirectory, { recursive: true });
    const live = openDatabase(livePath);
    try {
      safetyCopy = copyOut(live, safetyDirectory, now, sealWith);
    } finally {
      live.close();
    }
  }

  copyFileSync(backupPath, livePath);

  // A write-ahead log belonging to the file that was just replaced describes
  // pages that no longer exist. Left in place, SQLite would apply it.
  rmSync(`${livePath}-wal`, { force: true });
  rmSync(`${livePath}-shm`, { force: true });

  return {
    restoredFrom: backupPath,
    safetyCopy,
    integrity: integrityOf(livePath),
  };
}
