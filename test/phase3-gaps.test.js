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
import { getSetting } from '../src/lib/settings.js';
import { listAudit } from '../src/lib/audit.js';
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

const post = (base, path, fields, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });
const get = (base, path, cookie = '') => fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

async function signIn(base, name, pin) {
  const response = await post(base, '/login', { name, pin });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

test('setup accepts an optional shop name and stores it for sign-in and receipts', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const dir = mkdtempSync(join(tmpdir(), 'pos-setup-shop-'));
  const envPath = join(dir, '.env');
  writeFileSync(envPath, 'PORT=3000\nBACKUP_PASSPHRASE=\n');
  const before = process.env.BACKUP_PASSPHRASE;
  delete process.env.BACKUP_PASSPHRASE;
  const { base, stop } = await start(db, { envPath, backupDir: join(dir, 'backups'), dataDir: dir });

  try {
    const form = await (await get(base, '/setup')).text();
    assert.ok(form.includes('name="shop_name"'), 'setup offers a shop name field');

    const res = await post(base, '/setup', {
      shop_name: 'Faizan Corner Spaza',
      name: 'Faizan',
      pin: '1998',
      pin_again: '1998',
      passphrase: 'brown bread at seven',
      passphrase_again: 'brown bread at seven',
    });
    assert.equal(res.status, 302);
    assert.equal(getSetting(db, 'shop_name'), 'Faizan Corner Spaza');

    const login = await (await get(base, '/login')).text();
    assert.match(login, /Faizan Corner Spaza/);
  } finally {
    if (before === undefined) delete process.env.BACKUP_PASSPHRASE;
    else process.env.BACKUP_PASSPHRASE = before;
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('owner can reach Settings from the top bar and update the adjustment threshold in integer cents', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const { base, stop } = await start(db);

  try {
    const cookie = await signIn(base, 'Faizan', '1998');
    const till = await (await get(base, '/till', cookie)).text();
    const nav = till.slice(till.indexOf('<nav'), till.indexOf('</nav>'));
    assert.ok(nav.includes('href="/settings"'), 'Settings link is in the top bar for the owner');

    const settingsPage = await (await get(base, '/settings', cookie)).text();
    assert.ok(settingsPage.includes('name="adjustment_threshold"'), 'threshold field is shown');
    assert.match(settingsPage, /value="20\.00"/);

    const bad = await post(
      base,
      '/settings',
      { shop_name: 'Corner', shop_address: '', receipt_paper_mm: '58', adjustment_threshold: '-5' },
      cookie
    );
    assert.equal(bad.status, 400);
    assert.equal(getSetting(db, 'adjustment_threshold_cents'), '2000');

    const ok = await post(
      base,
      '/settings',
      { shop_name: 'Corner', shop_address: '', receipt_paper_mm: '58', adjustment_threshold: '35.50' },
      cookie
    );
    assert.equal(ok.status, 302);
    assert.equal(getSetting(db, 'adjustment_threshold_cents'), '3550');
  } finally {
    await stop();
  }
});

test('receipts and price history always use Johannesburg shop time, not UTC or host local time', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const breadId = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const bread = { id: breadId, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };

  // 2026-11-23T22:30:00Z is 2026-11-24 00:30 in Johannesburg (UTC+2).
  const lateUtc = new Date('2026-11-23T22:30:00.000Z');
  const saleId = completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1750 }],
    userId: owner,
    now: lateUtc,
  });

  const text = receiptText(receiptData(db, saleId));
  assert.match(text, /2026-11-24 00:30/, 'receipt uses Johannesburg shop time');

  db.prepare(
    'INSERT INTO price_history (product_id, old_price_cents, new_price_cents, changed_at, user_id) VALUES (?, ?, ?, ?, ?)'
  ).run(breadId, 1600, 1750, lateUtc.toISOString(), owner);

  const { base, stop } = await start(db);
  try {
    const cookie = await signIn(base, 'Faizan', '1998');
    const html = await (await get(base, '/prices?q=Brown', cookie)).text();
    assert.match(html, /2026-11-24/, 'price screen shows Johannesburg date, not UTC date');
  } finally {
    await stop();
  }
});

test('past sales can be filtered by shop date and return all sales from that day', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const bread = {
    id: createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1000 }),
    name: 'Bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    price_cents: 1000,
  };

  // One sale on 2026-11-20, then 55 sales on 2026-11-24 so 0001 falls off the default 50-row list.
  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [{ method: 'CASH', amount_cents: 1000 }],
    userId: owner,
    now: new Date('2026-11-20T10:00:00+02:00'),
  });
  for (let i = 0; i < 55; i += 1) {
    completeSale(db, {
      cart: addLine([], bread, 1),
      payments: [{ method: 'CASH', amount_cents: 1000 }],
      userId: owner,
      now: new Date('2026-11-24T10:00:00+02:00'),
    });
  }

  const { base, stop } = await start(db);
  try {
    const cookie = await signIn(base, 'Faizan', '1998');
    const oldDay = await (await get(base, '/sales?date=2026-11-20', cookie)).text();
    assert.match(oldDay, /0001/);
    assert.doesNotMatch(oldDay, /0056/);

    const busyDay = await (await get(base, '/sales?date=2026-11-24', cookie)).text();
    assert.match(busyDay, /0002/, 'shows earliest sale on a busy >50-sale day');
    assert.match(busyDay, /0056/, 'shows latest sale on that day');

    const bad = await get(base, '/sales?date=not-a-date', cookie);
    assert.equal(bad.status, 400);
  } finally {
    await stop();
  }
});

test('a full giveaway records GIVEAWAY stock movement and logs GIVEAWAY in audit_log', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  const breadId = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  const bread = { id: breadId, name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 };

  completeSale(db, {
    cart: addLine([], bread, 1),
    payments: [],
    adjustments: [{ type: 'GIVEAWAY', amount_cents: 1750, reason: 'Community helper', authorised_by: owner }],
    userId: owner,
  });

  const movement = db.prepare('SELECT type, qty_change FROM stock_movements WHERE product_id = ?').get(breadId);
  assert.equal(movement.type, 'GIVEAWAY');
  assert.equal(movement.qty_change, -1);

  const audit = listAudit(db);
  assert.equal(audit[0].action, 'GIVEAWAY');
  assert.equal(audit[0].after.amount_cents, 1750);
  assert.equal(audit[0].after.reason, 'Community helper');

  const { base, stop } = await start(db);
  try {
    const cookie = await signIn(base, 'Faizan', '1998');
    const html = await (await get(base, '/audit', cookie)).text();
    assert.match(html, /Giveaway/);
    assert.match(html, /Community helper/);
  } finally {
    await stop();
  }
});
