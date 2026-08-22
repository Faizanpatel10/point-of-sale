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

test('opening the site at / sends the cashier to sign in', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/`, { redirect: 'manual' });

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  } finally {
    await stopApp(server, db);
  }
});

test('GET /login renders the form to sign in with', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/login`);
    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(html, /name="name"/);
    assert.match(html, /name="pin"/);
    assert.match(html, /type="password"/, 'the PIN is not shown as it is typed');
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong PIN lands on the login page, not a 404', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const rejected = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '9999' }),
      redirect: 'manual',
    });

    assert.equal(rejected.status, 302);
    const destination = rejected.headers.get('location');

    // Follow it the way a browser would. This is the whole point: the redirect
    // used to point at a route that did not exist.
    const followed = await fetch(`${base}${destination}`);
    assert.equal(followed.status, 200, 'the page it redirects to actually exists');
    assert.match(await followed.text(), /again/i, 'and says the sign in failed');
  } finally {
    await stopApp(server, db);
  }
});

test('a wrong PIN gives no session cookie', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '9999' }),
      redirect: 'manual',
    });

    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /sid=/);
  } finally {
    await stopApp(server, db);
  }
});

test('signing in lands on the till, the screen used all day', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '1234' }),
      redirect: 'manual',
    });

    assert.equal(response.headers.get('location'), '/till');
  } finally {
    await stopApp(server, db);
  }
});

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

// Same rule as the manager box. A cashier who types their name in lowercase is
// not an intruder, and refusing them burns one of their five attempts.
// Deliberately before the throttle test: that one locks this address.
test('a name typed in any case, or with a stray space, still signs in', async () => {
  const db = databaseWithUser('Ayesha', '1234');
  const { server, base } = await startApp(db);

  try {
    for (const typed of ['ayesha', 'AYESHA', ' Ayesha ', 'AyEsHa']) {
      const response = await fetch(`${base}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ name: typed, pin: '1234' }),
        redirect: 'manual',
      });

      assert.equal(response.headers.get('location'), '/till', `${JSON.stringify(typed)} signs in`);
      assert.match(response.headers.get('set-cookie') ?? '', /sid=/);
    }

    // And none of that loosens the PIN.
    const wrong = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'ayesha', pin: '9999' }),
      redirect: 'manual',
    });
    assert.equal(wrong.headers.get('location'), '/login?failed=1');
  } finally {
    await stopApp(server, db);
  }
});

test('five wrong PINs lock sign-in for a minute', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  const wrong = () =>
    fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '0000' }),
      redirect: 'manual',
    });

  try {
    for (let i = 0; i < 5; i++) {
      const response = await wrong();
      assert.equal(response.headers.get('location'), '/login?failed=1');
    }

    const locked = await wrong();
    assert.equal(locked.headers.get('location'), '/login?locked=1');

    const page = await (await fetch(`${base}/login?locked=1`)).text();
    assert.match(page, /Too many wrong PINs/);

    // Even the correct PIN is refused while locked — otherwise the lock is a
    // message with no force behind it.
    const correct = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '1234' }),
      redirect: 'manual',
    });
    assert.equal(correct.headers.get('location'), '/login?locked=1');
    assert.doesNotMatch(correct.headers.get('set-cookie') ?? '', /sid=/);
  } finally {
    await stopApp(server, db);
  }
});

test('a session token identifies its user, and a forged one identifies nobody', async () => {
  const { createSession, getSession } = await import('../src/lib/session.js');

  const token = createSession(42);

  assert.deepEqual(getSession(token), { userId: 42 });
  assert.equal(getSession('a'.repeat(64)), null, 'an invented token gets nothing');
});
