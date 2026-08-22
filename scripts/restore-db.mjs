// npm run restore-db backups/pos-2026-08-22-1510.db
//
// Close the till first. A file being used by the running app cannot be replaced,
// and Windows will refuse rather than half-replace it.
import 'dotenv/config';
import { restoreDatabase } from '../src/lib/restore.js';

const [backupPath] = process.argv.slice(2);
const livePath = process.env.DB_PATH ?? 'data/pos.db';

if (!backupPath) {
  console.error('Which backup? For example:');
  console.error('  npm run restore-db backups/pos-2026-08-22-1510.db');
  console.error('Close the till before restoring.');
  process.exit(1);
}

try {
  const { restoredFrom, safetyCopy, integrity } = restoreDatabase({
    backupPath,
    livePath,
    safetyDirectory: 'backups',
  });

  console.log(`Restored ${livePath} from ${restoredFrom}`);
  if (safetyCopy) console.log(`What was there before is saved at ${safetyCopy}`);
  console.log(`Integrity check on the restored database: ${integrity}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
