// npm run restore-db backups/pos-2026-08-22-1510.db
//
// Close the till first. A file being used by the running app cannot be replaced,
// and Windows will refuse rather than half-replace it.
//
// A sealed copy (.db.enc) asks for its passphrase: the owner's USB passphrase
// for a stick copy, or BACKUP_PASSPHRASE from .env for an hourly one:
//   npm run restore-db E:\spaza-backups\pos-2026-08-22-1805.db.enc
//   npm run restore-db backups/pos-2026-08-22-1510.db.enc
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { restoreDatabase } from '../src/lib/restore.js';
import { sealingPassphrase } from '../src/lib/backup.js';

// Typing is not echoed: the passphrase opens every USB copy the shop has.
// readline has no option for this, so its output is silenced while reading.
async function askPassphrase() {
  process.stdout.write('Passphrase for the backup: ');
  const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  reader._writeToOutput = () => {};
  const answer = await new Promise((resolve) => reader.question('', resolve));
  reader.close();
  process.stdout.write('\n');
  return answer;
}

const [backupPath] = process.argv.slice(2);
const livePath = process.env.DB_PATH ?? 'data/pos.db';

if (!backupPath) {
  console.error('Which backup? For example:');
  console.error('  npm run restore-db backups/pos-2026-08-22-1510.db');
  console.error('Close the till before restoring.');
  process.exit(1);
}

if (!existsSync(backupPath)) {
  console.error(`There is no backup at ${backupPath}`);
  process.exit(1);
}

const passphrase = backupPath.endsWith('.enc') ? await askPassphrase() : undefined;

try {
  const { restoredFrom, safetyCopy, integrity } = restoreDatabase({
    backupPath,
    passphrase,
    livePath,
    safetyDirectory: 'backups',
    sealWith: sealingPassphrase(process.env.BACKUP_PASSPHRASE),
  });

  console.log(`Restored ${livePath} from ${restoredFrom}`);
  if (safetyCopy) console.log(`What was there before is saved at ${safetyCopy}`);
  console.log(`Integrity check on the restored database: ${integrity}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
