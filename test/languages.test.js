import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createProduct } from '../src/lib/products.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { receiptData, receiptText } from '../src/lib/receipt.js';
import { t, detectBrowserLanguage, LANGUAGES } from '../src/lib/strings.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function start(db, opts = {}) {
  const server = createApp(db, opts).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    server.close();
    await once(server, 'close');
    db.close();
  };
  return { base, stop };
}

const post = (base, path, fields, cookie = '', headers = {}) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, ...headers },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
const get = (base, path, cookie = '', headers = {}) =>
  fetch(`${base}${path}`, { headers: { cookie, ...headers }, redirect: 'manual' });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('detectBrowserLanguage maps browser Accept-Language headers to supported scripts and falls back to en', () => {
  assert.equal(detectBrowserLanguage('gu-IN,gu;q=0.9,en;q=0.8'), 'gu');
  assert.equal(detectBrowserLanguage('gu-Latn,en;q=0.8'), 'gu-Latn');
  assert.equal(detectBrowserLanguage('hi-IN,hi;q=0.9'), 'hi');
  assert.equal(detectBrowserLanguage('hi-Latn'), 'hi-Latn');
  assert.equal(detectBrowserLanguage('en-ZA,en;q=0.9'), 'en');
  assert.equal(detectBrowserLanguage('fr-FR,fr;q=0.9'), 'en');
  assert.equal(detectBrowserLanguage(''), 'en');
  assert.deepEqual(
    LANGUAGES.map((l) => l.code),
    ['en', 'gu', 'gu-Latn', 'hi', 'hi-Latn']
  );
});

test('all five locales translate core strings and fall back safely to English', () => {
  assert.notEqual(t('till.payCash', 'gu'), t('till.payCash', 'en'));
  assert.notEqual(t('till.payCash', 'gu-Latn'), t('till.payCash', 'en'));
  assert.notEqual(t('till.payCash', 'hi'), t('till.payCash', 'en'));
  assert.notEqual(t('till.payCash', 'hi-Latn'), t('till.payCash', 'en'));
  // Missing keys fall back cleanly to English rather than throwing.
  assert.equal(t('till.title', 'unknown-lang'), 'Till');
});

test('first-time setup defaults to browser language and saves the owner preference', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const dir = mkdtempSync(join(tmpdir(), 'pos-lang-setup-'));
  const envPath = join(dir, '.env');
  writeFileSync(envPath, 'PORT=3000\nBACKUP_PASSPHRASE=\n');
  const before = process.env.BACKUP_PASSPHRASE;
  delete process.env.BACKUP_PASSPHRASE;
  const { base, stop } = await start(db, { envPath, backupDir: join(dir, 'backups'), dataDir: dir });

  try {
    // Browser asks for Hindi: /setup renders in Hindi and pre-selects hi
    const setupHi = await (await get(base, '/setup', '', { 'accept-language': 'hi-IN,hi;q=0.9' })).text();
    assert.ok(setupHi.includes('name="language"'), 'setup includes language selector');
    assert.match(setupHi, /value="hi" selected/);
    assert.ok(setupHi.includes(t('setup.button', 'hi')));

    // Owner picks Gujarati Romanised during setup
    const done = await post(base, '/setup', {
      shop_name: 'Corner Shop',
      name: 'Faizan',
      pin: '1998',
      pin_again: '1998',
      language: 'gu-Latn',
      passphrase: 'brown bread at seven',
      passphrase_again: 'brown bread at seven',
    });
    assert.equal(done.status, 302);
    assert.equal(db.prepare('SELECT language FROM users WHERE name = ?').get('Faizan').language, 'gu-Latn');

    const cookie = await signIn(base, 'Faizan', '1998');
    const till = await (await get(base, '/till', cookie)).text();
    assert.ok(till.includes(t('till.payCash', 'gu-Latn')), 'signed-in till uses owner language preference');
  } finally {
    if (before === undefined) delete process.env.BACKUP_PASSPHRASE;
    else process.env.BACKUP_PASSPHRASE = before;
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('users can switch their own language preference while receipts stay strictly English', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const userId = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner', language: 'en' });
  const breadId = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const saleId = completeSale(db, {
    cart: addLine([], { id: breadId, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 }, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId,
  });

  const { base, stop } = await start(db);
  try {
    const cookie = await signIn(base, 'Faizan', '1998');

    // Switch language to Gujarati native script on account screen
    const switched = await post(base, '/account/language', { language: 'gu' }, cookie);
    assert.equal(switched.status, 302);
    assert.equal(db.prepare('SELECT language FROM users WHERE id = ?').get(userId).language, 'gu');

    const tillGu = await (await get(base, '/till', cookie)).text();
    assert.ok(tillGu.includes(t('till.payCash', 'gu')));

    // Receipts ALWAYS stay in English (tax documents)
    const receiptHtml = await (await get(base, `/sales/${saleId}/receipt`, cookie)).text();
    const plain = receiptText(receiptData(db, saleId));
    assert.match(plain, /TOTAL/);
    assert.match(plain, /Cash/);
    assert.ok(receiptHtml.includes('TOTAL'));
    assert.ok(receiptHtml.includes('Cashier: Faizan'));

    // Login screen before sign-in uses browser Accept-Language
    const loginHi = await (await get(base, '/login', '', { 'accept-language': 'hi-Latn' })).text();
    assert.ok(loginHi.includes(t('login.submit', 'hi-Latn')));

    // Owner can create a staff member with a preferred language and update it later
    const created = await post(
      base,
      '/users',
      { name: 'Priya', role: 'cashier', pin: '4829', pin_again: '4829', language: 'hi' },
      cookie
    );
    assert.equal(created.status, 302);
    const priya = db.prepare('SELECT id, language FROM users WHERE name = ?').get('Priya');
    assert.equal(priya.language, 'hi');

    const updated = await post(base, `/users/${priya.id}/language`, { language: 'gu-Latn' }, cookie);
    assert.equal(updated.status, 302);
    assert.equal(db.prepare('SELECT language FROM users WHERE id = ?').get(priya.id).language, 'gu-Latn');

    // Product form saves optional Gujarati and Hindi product names
    const addedProd = await post(
      base,
      '/products',
      { name: 'Milk 1L', name_gu: 'દૂધ 1L', name_hi: 'दूध 1L', price: '19.50', sell_by: 'EACH' },
      cookie
    );
    assert.equal(addedProd.status, 302);
    const milk = db.prepare('SELECT name_gu, name_hi FROM products WHERE name = ?').get('Milk 1L');
    assert.equal(milk.name_gu, 'દૂધ 1L');
    assert.equal(milk.name_hi, 'दूध 1L');
  } finally {
    await stop();
  }
});
