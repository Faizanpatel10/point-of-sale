import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupFileName, vacuumInto } from './backup.js';
import { recordAudit } from './audit.js';

// A USB stick leaves the shop, and gets lost. What is on it must be useless to
// whoever finds it: every sale, every customer's name, phone and debt.
//
// The file is MAGIC, then the salt, the IV and the GCM tag, then the sealed
// database. GCM refuses to open a file that was changed by even one bit, so a
// wrong passphrase or a damaged stick can never be restored as a broken shop.
const MAGIC = Buffer.from('SPZ1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES;
export const MIN_PASSPHRASE = 12;

const keyFrom = (passphrase, salt) => scryptSync(String(passphrase), salt, 32);

export function encryptBackup(plain, passphrase) {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), sealed]);
}

export function decryptBackup(file, passphrase) {
  if (file.length < HEADER_BYTES || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('That file is not a USB backup from this till.');
  }
  let at = MAGIC.length;
  const salt = file.subarray(at, (at += SALT_BYTES));
  const iv = file.subarray(at, (at += IV_BYTES));
  const tag = file.subarray(at, (at += TAG_BYTES));

  const decipher = createDecipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(file.subarray(at)), decipher.final()]);
  } catch (error) {
    throw new Error('The passphrase is wrong or the file is damaged. Nothing was restored.', { cause: error });
  }
}

export function writeUsbBackup(db, { targetDir, passphrase, userId, now = new Date() }) {
  if (String(passphrase ?? '').length < MIN_PASSPHRASE) {
    throw new Error(`The passphrase must be at least ${MIN_PASSPHRASE} characters.`);
  }
  if (!existsSync(targetDir)) {
    throw new Error(`That drive or folder cannot be found: ${targetDir}`);
  }

  // The plain copy lives only on this PC, for as long as it takes to seal it.
  const work = mkdtempSync(join(tmpdir(), 'pos-usb-'));
  let plain;
  try {
    plain = readFileSync(vacuumInto(db, join(work, 'plain.db')));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const folder = join(targetDir, 'spaza-backups');
  mkdirSync(folder, { recursive: true });
  const name = `${backupFileName(now)}.enc`;
  const path = join(folder, name);
  // Written under another name first, so a stick pulled out halfway leaves a
  // .part file nobody would try to restore, rather than a short .enc file.
  writeFileSync(`${path}.part`, encryptBackup(plain, passphrase));
  renameSync(`${path}.part`, path);

  recordAudit(db, { userId, action: 'USB_BACKUP', entity: 'backup', after: { file: name }, now });
  return path;
}
