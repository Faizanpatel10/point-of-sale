// npm run add-user -- "Ayesha" owner
//
// The PIN is asked for, twice, and not shown. Typed on the command line it
// would sit in plain text in the shell's history for the next person at the PC.
//
// A script rather than a migration on purpose. A migration carrying a hashed
// PIN would put a real, working PIN in the repository and in every clone of
// it, and it would be the same PIN in every shop that ever ran this code.
import 'dotenv/config';
import { createInterface } from 'node:readline';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { pinProblem } from '../src/lib/pin.js';

const args = process.argv.slice(2);
const ROLES = ['cashier', 'manager', 'owner'];

if (args.length === 3) {
  console.error('Do not put the PIN on the command line: it is saved in the shell history.');
  console.error('Usage: npm run add-user -- "<name>" <cashier|manager|owner>   (the PIN is asked for)');
  process.exit(1);
}

const [name, role] = args;
if (!name || !ROLES.includes(role)) {
  console.error('Usage: npm run add-user -- "<name>" <cashier|manager|owner>   (the PIN is asked for)');
  process.exit(1);
}

// readline has no option to hide typing, so its output is silenced while
// reading. Lines are read from one iterator so piped input is not lost.
const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
reader._writeToOutput = () => {};
const lines = reader[Symbol.asyncIterator]();
async function ask(prompt) {
  process.stdout.write(prompt);
  const { value } = await lines.next();
  process.stdout.write('\n');
  return String(value ?? '').trim();
}

const pin = await ask(`PIN for ${name}: `);
const again = await ask('The same PIN again: ');
reader.close();

if (pin !== again) {
  console.error('The two PINs did not match. Nothing was added.');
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
  console.log(`Added ${role} "${name}" as user ${id}.`);
} finally {
  db.close();
}
