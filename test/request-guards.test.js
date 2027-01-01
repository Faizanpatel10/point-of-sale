import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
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
    assert.ok(headers['content-security-policy'].includes("frame-ancestors 'none'"));
  } finally {
    await stopApp(server, db);
  }
});

test('a missing page keeps the same framing and form protections as a real page', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const missing = await send(port, { path: '/no-such-page' });
    assert.equal(missing.status, 404);
    assert.ok(missing.headers['content-security-policy'].includes("frame-ancestors 'none'"));
    assert.ok(missing.headers['content-security-policy'].includes("form-action 'self'"));
    assert.equal(missing.headers['x-frame-options'], 'DENY');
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

const HOST = (port) => ({ host: `127.0.0.1:${port}` });

// Nothing in this system is fetched from elsewhere, so the browser can be told
// to refuse anything that is: an injected script tag, a form aimed off the PC.
test('the browser is told to load and post to this PC only', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const { headers } = await send(port, { headers: HOST(port) });
    const policy = headers['content-security-policy'];
    for (const rule of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "form-action 'self'", "base-uri 'none'", "object-src 'none'"]) {
      assert.ok(policy.includes(rule), rule);
    }
    assert.ok(!policy.includes('unsafe-inline'), 'no unsafe-inline in CSP');
    assert.equal(headers['referrer-policy'], 'same-origin');
  } finally {
    await stopApp(server, db);
  }
});

// One PC, several people. Back after somebody signs out must not bring a
// customer's page or a receipt out of the browser cache.
test('pages are not kept in the browser cache, the stylesheet may be', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    assert.equal((await send(port, { headers: HOST(port) })).headers['cache-control'], 'no-store');
    assert.notEqual((await send(port, { path: '/style.css', headers: HOST(port) })).headers['cache-control'], 'no-store');
  } finally {
    await stopApp(server, db);
  }
});

// Same-site cookies still travel from a page served on another port of this
// PC, and a GET has no Origin to check. The browser's own Sec-Fetch-Site says
// where the request came from.
test('a request started by another site or port is refused, even a GET', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    for (const site of ['cross-site', 'same-site']) {
      const refused = await send(port, { path: '/health', headers: { ...HOST(port), 'sec-fetch-site': site } });
      assert.equal(refused.status, 403, site);
    }
    for (const site of ['same-origin', 'none']) {
      const allowed = await send(port, { path: '/health', headers: { ...HOST(port), 'sec-fetch-site': site } });
      assert.equal(allowed.status, 200, site);
    }
  } finally {
    await stopApp(server, db);
  }
});

test('a post that is not a form is refused like a wrong PIN, not a crash', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const response = await send(port, {
      method: 'POST',
      headers: { ...HOST(port), 'content-type': 'application/json' },
      body: '{"name":"Suraya","pin":"1357"}',
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.location, '/login?failed=1');
  } finally {
    await stopApp(server, db);
  }
});

// A double tap or Enter plus the button posts a field twice. Every screen reads
// fields as text, so the last one typed is the one that counts.
test('a field posted twice counts once, as the last value', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const response = await send(port, {
      method: 'POST',
      headers: { ...HOST(port), 'content-type': FORM },
      body: 'name=Nobody&name=Suraya&pin=1357',
    });
    assert.equal(response.headers.location, '/till');
  } finally {
    await stopApp(server, db);
  }
});

test('an absurdly long field is refused before any screen sees it', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const response = await send(port, {
      method: 'POST',
      headers: { ...HOST(port), 'content-type': FORM },
      body: `name=${'A'.repeat(5000)}&pin=1357`,
    });
    assert.equal(response.status, 400);
  } finally {
    await stopApp(server, db);
  }
});

function ejsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...ejsFiles(full));
    else if (entry.name.endsWith('.ejs')) out.push(full);
  }
  return out;
}

test('views have no inline scripts, inline event handlers, or unescaped variable tags', () => {
  const viewsDir = join(import.meta.dirname, '..', 'views');
  for (const file of ejsFiles(viewsDir)) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/<script(?:\s[^>]*)?>[\s\S]+?<\/script>/i.test(text), `inline script in ${file}`);
    assert.ok(!/\bon[a-z]+\s*=/i.test(text), `inline event handler in ${file}`);
    for (const match of text.matchAll(/<%-([\s\S]*?)%>/g)) {
      const expr = match[1].trim();
      assert.ok(
        expr.startsWith('include(') || expr.startsWith('here('),
        `unexpected unescaped tag <%- ${expr} %> in ${file}`
      );
    }
  }
});


// This used to reach the 500 page before the bar's details had been worked
// out, so the page itself threw and the browser was handed a stack trace with
// the server's file paths in it.
test('a form bigger than the body limit is refused in a sentence, not with a stack trace', async () => {
  const db = shop();
  const { server, port } = await startApp(db);

  try {
    const big = `csv=${'x'.repeat(1_100_000)}`;
    const response = await send(port, {
      method: 'POST',
      path: '/login',
      headers: { 'content-type': FORM, 'content-length': String(big.length) },
      body: big,
    });

    assert.equal(response.status, 413);
    assert.match(response.text, /far too long/);
    assert.doesNotMatch(response.text, /node_modules|ReferenceError|\.ejs/);
  } finally {
    await stopApp(server, db);
  }
});
