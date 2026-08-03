// npm run backup-db — writes backups/pos-YYYY-MM-DD-HHmm.db
import { existsSync } from 'node:fs';
import { openDatabase } from '../src/lib/db.js';
import { backupDatabase } from '../src/lib/backup.js';

const SOURCE = 'data/pos.db';

if (!existsSync(SOURCE)) {
  console.error(`No database at ${SOURCE} — nothing to back up.`);
  process.exit(1);
}

const db = openDatabase(SOURCE);

try {
  console.log(`Backed up ${SOURCE} to ${backupDatabase(db, 'backups')}`);
} finally {
  db.close();
}
