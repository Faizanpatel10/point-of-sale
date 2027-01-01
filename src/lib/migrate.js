import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// beforeUpgrade runs once, after the pending migrations are known and before
// the first of them touches the database, but only on a database that has
// already had migrations run. A brand new one has nothing to lose. If it
// throws, nothing is applied.
export function migrate(db, directory, { beforeUpgrade = null } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');

  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name)
  );
  const record = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)');

  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const pending = files.filter((name) => !applied.has(name));
  if (beforeUpgrade && pending.length > 0 && applied.size > 0) beforeUpgrade();

  for (const name of pending) {
    const sql = readFileSync(join(directory, name), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      record.run(name);
    })();
  }
}
