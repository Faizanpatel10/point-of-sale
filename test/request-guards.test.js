import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Suraya', pin: '1357', role: 'cashier' });
  return db;
}

async function startApp(db) {
  const server = createApp(db).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: server.address().port };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

// fetch will not let a test choose the Host header, and Host is the whole
// point of some of these, so this goes through node:http directly.
const send = (port, { method = 'GET', path = '/login', headers = {}, body = '' } = {}) =>
  new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (incoming) => {
      let text = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk) => (text += chunk));
      incoming.on('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers, text }));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });

const FORM = 'application/x-www-form-urlencoded';

test('pages say nothing about the server and cannot be framed by another site', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const { headers } = await send(port);
    assert.equal(headers['x-powered-by'], undefined);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['x-frame-options'], 'DENY');
    assert.equal(headers['content-security-policy'], "frame-ancestors 'none'");
  } finally {
    await stopApp(server, db);
  }
});

// A web page opened on the till PC can point its own domain at 127.0.0.1
// (DNS rebinding) and then talk to the till as if it were that site.
test('a request addressed to any other site name is refused', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const foreign = await send(port, { path: '/health', headers: { host: 'evil.example' } });
    assert.equal(foreign.status, 403);
    assert.match(foreign.text, /only answers to this PC/);

    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      assert.equal((await send(port, { path: '/health', headers: { host } })).status, 200, host);
    }
  } finally {
    await stopApp(server, db);
  }
});

// Same-site cookies stop other websites, but another web service running on
// this PC on a different port counts as the same site.
test('a form posted from another origin is refused before it does anything', async () => {
  const db = shop();
  const { server, port } = await startApp(db);
  const signIn = (origin, host = `127.0.0.1:${port}`) =>
    send(port, {
      method: 'POST',
      path: '/login',
      headers: { 'content-type': FORM, host, ...(origin ? { origin } : {}) },
      body: 'name=Suraya&pin=1357',
    });

  try {
    for (const origin of ['http://evil.example', `http://127.0.0.1:${port + 1}`, 'null']) {
      const refused = await signIn(origin);
      assert.equal(refused.status, 403, origin);
      assert.equal(refused.headers['set-cookie'], undefined, origin);
    }

    assert.equal((await signIn(`http://127.0.0.1:${port}`)).headers.location, '/till', 'the till itself');
    assert.equal(
      (await signIn(`http://localhost:${port}`, `localhost:${port}`)).headers.location,
      '/till',
      'by its other name'
    );
    assert.equal((await signIn(null)).headers.location, '/till', 'no Origin at all, as from a script on this PC');
  } finally {
    await stopApp(server, db);
  }
});
