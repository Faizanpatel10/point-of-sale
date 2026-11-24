import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const CSS = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Ayesha', pin: '4826', role: 'owner' });
  createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  return db;
}

async function start(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stop(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

async function signIn(base, name, pin) {
  const response = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name, pin }),
    redirect: 'manual',
  });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const page = (base, path, cookie) => fetch(`${base}${path}`, { headers: { cookie } }).then((response) => response.text());

test('a mistake is drawn in the alarm colour, not as ordinary text', () => {
  const start = CSS.indexOf('[role="alert"]');
  assert.ok(start !== -1, 'alerts have no rule');
  const rule = CSS.slice(start, CSS.indexOf('}', start));
  assert.ok(rule.includes('var(--alarm)'));
});

test('every signed-in screen keeps the till bar, and marks the page you are on', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const cookie = await signIn(base, 'Ayesha', '4826');
    for (const path of ['/products', '/stock', '/sales', '/credit']) {
      const html = await page(base, path, cookie);
      const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
      assert.ok(nav.includes('href="/till"'), `${path} has no till bar`);
      assert.ok(nav.includes('Till closed'), `${path} does not say whether the till is open`);
    }
    const products = await page(base, '/products', cookie);
    assert.match(products, /href="\/products" aria-current="page"/);
    const stock = await page(base, '/stock', cookie);
    assert.match(stock, /href="\/stock" aria-current="page"/);
    assert.doesNotMatch(stock, /href="\/products" aria-current="page"/);
  } finally {
    await stop(server, db);
  }
});

test('a refusal names the page that was closed', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const cookie = await signIn(base, 'Suraya', '3691');
    const prices = await page(base, '/prices', cookie);
    assert.match(prices, /<h1>Change prices<\/h1>/);
    assert.match(prices, /Only the owner can change prices/);
    const report = await page(base, '/report', cookie);
    assert.match(report, /<h1>Day(&#39;|')s figures<\/h1>/);
  } finally {
    await stop(server, db);
  }
});

test('the products page offers shop settings to the owner only', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const owner = await signIn(base, 'Ayesha', '4826');
    const cashier = await signIn(base, 'Suraya', '3691');
    assert.match(await page(base, '/products', owner), /href="\/settings"/);
    assert.doesNotMatch(await page(base, '/products', cashier), /href="\/settings"/);
  } finally {
    await stop(server, db);
  }
});

test('saving the shop details says so', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const cookie = await signIn(base, 'Ayesha', '4826');
    const saved = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ shop_name: 'Corner Shop', shop_address: '12 Main Road', receipt_paper_mm: '80' }),
      redirect: 'manual',
    });
    assert.equal(saved.headers.get('location'), '/settings?saved=1');
    const html = await page(base, saved.headers.get('location'), cookie);
    assert.match(html, /Saved\./);
  } finally {
    await stop(server, db);
  }
});

test('the price page says to type a name before it lists anything', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const cookie = await signIn(base, 'Ayesha', '4826');
    const html = await page(base, '/prices', cookie);
    assert.match(html, /Type a name/);
  } finally {
    await stop(server, db);
  }
});

test('more groups this sale, the drawer, and the end of the shift', async () => {
  const db = shop();
  const { server, base } = await start(db);
  try {
    const cookie = await signIn(base, 'Suraya', '3691');
    const html = await page(base, '/till/more', cookie);
    const sale = html.indexOf('This sale');
    const drawer = html.indexOf('The drawer');
    const shift = html.indexOf('End of shift');
    assert.ok(sale !== -1 && drawer > sale && shift > drawer);
    assert.ok(html.indexOf('Sign out') > shift);
  } finally {
    await stop(server, db);
  }
});

test('sign-in shows the shop name once it has been set', async () => {
  const db = shop();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('shop_name', 'Corner Shop');
  const { server, base } = await start(db);
  try {
    const html = await (await fetch(`${base}/login`)).text();
    assert.match(html, /Corner Shop/);
    assert.match(html, /<h1>Sign in<\/h1>/);
  } finally {
    await stop(server, db);
  }
});
