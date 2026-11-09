import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function migrated() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  return db;
}

test('GET /health returns 200 and { ok: true }', async () => {
  const db = migrated();
  const server = createApp(db).listen(0);
  await once(server, 'listening');

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

// It used to answer ok without looking at anything, so whatever watched it
// was told the till was fine with the database gone.
test('GET /health is not ok when the database cannot be read', async (t) => {
  const db = migrated();
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  t.mock.method(console, 'error', () => {});

  try {
    db.close();
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);

    assert.equal(response.status, 500);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});
