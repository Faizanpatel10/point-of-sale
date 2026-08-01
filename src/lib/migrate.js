import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function migrate(db, directory) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');

  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name)
  );
  const record = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)');

  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  for (const name of files) {
    if (applied.has(name)) continue;
    const sql = readFileSync(join(directory, name), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      record.run(name);
    })();
  }
}
