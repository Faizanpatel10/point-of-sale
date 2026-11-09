// npm run backup-db — writes backups/pos-YYYY-MM-DD-HHmm.db.enc, sealed with
// BACKUP_PASSPHRASE from .env (or .db, unsealed, if that is not set).
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { openDatabase } from '../src/lib/db.js';
import { backupDatabase, sealingPassphrase } from '../src/lib/backup.js';

const SOURCE = 'data/pos.db';

if (!existsSync(SOURCE)) {
  console.error(`No database at ${SOURCE} — nothing to back up.`);
  process.exit(1);
}

const db = openDatabase(SOURCE);

try {
  const path = backupDatabase(db, 'backups', new Date(), sealingPassphrase(process.env.BACKUP_PASSPHRASE));
  console.log(`Backed up ${SOURCE} to ${path}`);
  if (!path.endsWith('.enc')) console.error('This backup is not encrypted. Set BACKUP_PASSPHRASE in .env.');
} finally {
  db.close();
}
