import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { hashPin } from '../src/lib/pin.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function databaseWithUser(name = 'Ayesha', pin = '1234') {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const { hash, salt } = hashPin(pin);
  db.prepare('INSERT INTO users (name, pin_hash, pin_salt, role) VALUES (?, ?, ?, ?)').run(
    name,
    hash,
    salt,
    'owner'
  );
  return db;
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

test('POST /login with the correct PIN returns a session cookie', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '1234' }),
      redirect: 'manual',
    });

    assert.match(response.headers.get('set-cookie') ?? '', /sid=/);
  } finally {
    await stopApp(server, db);
  }
});
