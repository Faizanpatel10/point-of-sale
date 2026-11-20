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

// A real name with no PIN used to crash with a 500, while an unknown name got
// the ordinary "try again" page. The difference told anyone which names exist,
// and the crash skipped the attempt count.
test('a missing or doubled PIN is a wrong PIN, for a real name as for an unknown one', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  try {
    for (const body of ['name=Ayesha', 'name=Ayesha&pin=1&pin=2', 'name=Nobody']) {
      const response = await fetch(`${base}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        redirect: 'manual',
      });
      assert.equal(response.status, 302, body);
      assert.equal(response.headers.get('location'), '/login?failed=1', body);
    }
  } finally {
    await stopApp(server, db);
  }
});

test('a PIN left blank counts towards the lock like any wrong PIN', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  const blank = () =>
    fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Ayesha',
      redirect: 'manual',
    });

  try {
    for (let i = 0; i < 5; i++) await blank();
    assert.equal((await blank()).headers.get('location'), '/login?locked=1');
  } finally {
    await stopApp(server, db);
  }
});

// Every request at the till comes from 127.0.0.1, so a lock on the address
// alone was a lock on the whole shop: one person's five typos kept the next
// cashier out for a minute.
test('five wrong PINs for one name do not lock out a different person', async () => {
  const db = databaseWithUser('Ayesha', '2580');
  const { hash, salt } = hashPin('7413');
  db.prepare("INSERT INTO users (name, pin_hash, pin_salt, role) VALUES ('Bongani', ?, ?, 'cashier')").run(hash, salt);
  const { server, base } = await startApp(db);

  const signIn = (name, pin) =>
    fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name, pin }),
      redirect: 'manual',
    });

  try {
    for (let i = 0; i < 5; i++) await signIn('Ayesha', '0000');
    assert.equal((await signIn('Ayesha', '2580')).headers.get('location'), '/login?locked=1');
    assert.equal((await signIn('Bongani', '7413')).headers.get('location'), '/till');
  } finally {
    await stopApp(server, db);
  }
});

// A real name costs a PIN hash and an unknown one used to cost nothing, so
// the response time alone said which names were real.
test('an unknown name takes as long to refuse as a real name with a wrong PIN', async () => {
  const db = databaseWithUser();
  const { server, base } = await startApp(db);

  const timed = async (name) => {
    const started = process.hrtime.bigint();
    await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name, pin: '0000' }),
      redirect: 'manual',
    });
    return Number(process.hrtime.bigint() - started);
  };
  try {
    // Taken in turn, so a busy moment on the machine slows both alike.
    let real = Infinity;
    let unknown = Infinity;
    for (let round = 0; round < 5; round++) {
      real = Math.min(real, await timed('Ayesha'));
      unknown = Math.min(unknown, await timed('Nobody'));
    }
    assert.ok(unknown > real / 2, `unknown name ${unknown}ns vs real name ${real}ns`);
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
