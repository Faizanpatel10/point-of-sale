// npm run add-user -- "Ayesha" 4917 owner
//
// A script rather than a migration on purpose. A migration carrying a hashed
// PIN would put a real, working PIN in the repository and in every clone of
// it, and it would be the same PIN in every shop that ever ran this code.
import 'dotenv/config';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { pinProblem } from '../src/lib/pin.js';

const [name, pin, role] = process.argv.slice(2);
const ROLES = ['cashier', 'manager', 'owner'];

if (!name || !pin || !ROLES.includes(role)) {
  console.error('Usage: npm run add-user -- "<name>" <pin> <cashier|manager|owner>');
  process.exit(1);
}

const problem = pinProblem(pin);
if (problem === 'short') {
  console.error('The PIN must be at least four digits.');
  process.exit(1);
}
if (problem === 'obvious') {
  console.error('That PIN is too easy to guess. Not 1111, 1234, 4321 or 1212.');
  process.exit(1);
}

const db = openDatabase(process.env.DB_PATH);
migrate(db, 'migrations');

try {
  const id = createUser(db, { name, pin, role });
  // The PIN is deliberately not echoed back.
  console.log(`Added ${role} "${name}" as user ${id}.`);
} finally {
  db.close();
}
