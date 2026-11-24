import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct, addBarcode } from '../src/lib/products.js';
import { createUser } from '../src/lib/users.js';
import { openShift } from '../src/lib/shifts.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

// The till turns anyone without a session away to /login, so every request
// below carries the cashier signed in when the app started.
let signedIn = '';

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const hamper = createProduct(db, {
    name: 'Hamper',
    sell_by: 'EACH',
    vat_code: 'STD',
    price_cents: 10000,
  });
  addBarcode(db, hamper, '6003333333333');
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  return { db, hamper };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  signedIn = await signIn(base);
  return { server, base };
}

async function stopApp(server, db) {
  server.close();
  await once(server, 'close');
  db.close();
}

const post = (base, path, fields = {}, cookie = signedIn) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: new URLSearchParams(fields),
    redirect: 'manual',
  });

async function signIn(base) {
  const response = await post(base, '/login', { name: 'Suraya', pin: '1111' }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const till = async (base, cookie = signedIn) =>
  (await fetch(`${base}/till`, { headers: { cookie } })).text();

test('normally the cursor sits in the item box', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.match(html, /id="entry"[^>]*data-focus/, 'the item box asks for the cursor');
    // Counted on inputs only: the script mentions the selector by name too.
    assert.equal((html.match(/<input[^>]*data-focus/g) ?? []).length, 1, 'only one field asks');
  } finally {
    await stopApp(server, db);
  }
});

test('when the till asks for a customer, the cursor goes there instead', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const asked = await post(base, '/till/pay', { method: 'CREDIT' }, cookie);
    const html = await asked.text();

    // The bug this replaces: the script focused the item box on every load, so
    // the name was typed into the sale instead of the customer field, and the
    // till asked again forever.
    assert.match(html, /id="customer-name"[^>]*data-focus/, 'the name field asks for the cursor');
    assert.doesNotMatch(html, /id="entry"[^>]*data-focus/, 'and the item box gives it up');
    assert.equal((html.match(/<input[^>]*data-focus/g) ?? []).length, 1, 'exactly one field asks');
  } finally {
    await stopApp(server, db);
  }
});

test('the same applies when a manager is asked for', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const asked = await post(base, '/till/adjust', { type: 'ROUNDING', amount: '25.00' }, cookie);
    const html = await asked.text();

    assert.match(html, /id="round-manager"[^>]*data-focus/);
    assert.doesNotMatch(html, /id="entry"[^>]*data-focus/);
  } finally {
    await stopApp(server, db);
  }
});

test('while the till asks for a customer, Enter means Credit, not Cash', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    const asked = await post(base, '/till/pay', { method: 'CREDIT' }, cookie);
    const html = await asked.text();

    // Enter in a field presses the form's first submit button. With the name
    // fields showing, that button must carry CREDIT — otherwise typing the
    // name and pressing Enter tried to pay cash and threw the name away.
    const payForm = /action="\/till\/pay"([\s\S]*?)<\/form>/.exec(html)[1];
    const firstMethod = /name="method"[^>]*value="([A-Z]+)"/.exec(payForm)[1];
    assert.equal(firstMethod, 'CREDIT');
  } finally {
    await stopApp(server, db);
  }
});

test('on an ordinary sale the pay buttons start at Cash, as before', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    const payForm = /action="\/till\/pay"([\s\S]*?)<\/form>/.exec(html)[1];
    const firstMethod = /name="method"[^>]*value="([A-Z]+)"/.exec(payForm)[1];
    assert.equal(firstMethod, 'CASH');
  } finally {
    await stopApp(server, db);
  }
});

test('keys typed into a field are never read as a scan', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);
    assert.match(html, /<script src="\/app\.js"/);
    const script = await (await fetch(`${base}/app.js`)).text();

    // The scanner listener buffers fast keystrokes from anywhere on the page.
    // Characters landing in a field are someone typing — hijacking them stole
    // the customer's name out of the name box and rang it up as an item.
    assert.match(
      script,
      /addEventListener\('keydown'[\s\S]{0,300}closest\('input, textarea, select'\)/,
      'the keydown listener leaves field input alone'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('the script follows whatever is asking, rather than always the item box', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);
    assert.match(html, /<script src="\/app\.js"/);
    const script = await (await fetch(`${base}/app.js`)).text();

    assert.match(script, /querySelector\('\[data-focus\]'\)/, 'it looks for the asking field');
    // The old unconditional grab is gone.
    assert.doesNotMatch(script, /^\s*entry\.focus\(\);\s*$/m);
  } finally {
    await stopApp(server, db);
  }
});

test('a new customer typed at the till, with a manager, is created by completing the sale', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6003333333333' });

    // Step one: press Credit, get asked for the name.
    const asked = await post(base, '/till/pay', { method: 'CREDIT' }, cookie);
    assert.equal(asked.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 0);

    // Step two: type a name nobody has used before and press Credit again.
    const done = await post(
      base,
      '/till/pay',
      { method: 'CREDIT', customer_name: 'Brand New Person', customer_phone: '0829998888', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );

    assert.equal(done.status, 302);
    const customer = db.prepare('SELECT name, phone FROM customers').get();
    assert.deepEqual(customer, { name: 'Brand New Person', phone: '0829998888' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n, 1);
  } finally {
    await stopApp(server, db);
  }
});

// Pull a declaration out of a CSS rule by plain string search: escaping a
// selector into a regex has silently produced unmatchable patterns before.
function declaration(css, selector, property) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start !== -1, `no rule for ${selector}`);
  const block = css.slice(start, css.indexOf('}', start));
  const line = block.split('\n').find((row) => row.trim().startsWith(`${property}:`));
  assert.ok(line, `no ${property} in ${selector}`);
  return line.split(':')[1].trim().replace(';', '');
}

test('the money box is marked out by more than its label', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);
    const css = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');

    // An R sits inside the field, so the box reads as money before the label
    // is read at all.
    assert.match(html, /class="money-prefix"[^>]*>\s*R/);
    // Matched on the class among others, not on the exact attribute: the pay
    // box also carries a size modifier.
    assert.match(html, /<input[^>]*id="amount"[^>]*class="[^"]*money-box/);

    // Heavier border than an ordinary field, and a tint behind it. The chrome
    // is on the wrapper so the R can sit beside the digits instead of over them.
    const ordinary = Number.parseFloat(declaration(css, 'input[type="text"],\ninput[type="search"],\ninput[type="password"],\ninput[type="number"],\ninput[type="date"],\ninput:not([type]),\nselect', 'border').split('px')[0]);
    const money = Number.parseFloat(declaration(css, '.money-field', 'border').split('px')[0]);
    assert.ok(money > ordinary, `money border ${money}px must beat the ordinary ${ordinary}px`);

    const tint = declaration(css, '.money-field', 'background');
    assert.notEqual(tint, 'var(--paper)', 'the money box is not plain white');
    assert.match(tint, /var\(--money-tint\)/);

    // The inner field must not draw a second box, and must not stretch to
    // 100% of the wrapper (that slides the digits under the R).
    const inner = css.slice(css.indexOf('.money-field .money-box {'), css.indexOf('}', css.indexOf('.money-field .money-box {')));
    assert.ok(inner.includes('width: 0;'), 'leftover space only, never under the R');
    assert.ok(inner.includes('border: 0;'), 'one border, on the wrapper');
    assert.ok(inner.includes('outline: none;'), 'focus ring is on the wrapper');
    assert.ok(inner.includes('color: var(--ink)'), 'digits are not the same colour as the R gutter');
  } finally {
    await stopApp(server, db);
  }
});

test('the item box stays plain, so the two do not look alike', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);
    const entryTag = html.match(/<input id="entry"[^>]*>/)[0];

    assert.doesNotMatch(entryTag, /money-box/);
    // And no stray R in front of the box that takes barcodes and names.
    const entryForm = html.slice(html.indexOf('id="entry-form"'), html.indexOf('</form>', html.indexOf('id="entry-form"')));
    assert.doesNotMatch(entryForm, /money-prefix/);
  } finally {
    await stopApp(server, db);
  }
});

test('the two boxes say plainly which one takes money', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.match(html, /Add item to sale/, 'the top-left box');
    assert.match(html, /They gave/, 'the right-hand one');
    // The old labels were "Scan, price or name" and a bare "Amount", which is
    // what let a payment be typed into the sale.
    assert.doesNotMatch(html, /Scan, price or name/);
  } finally {
    await stopApp(server, db);
  }
});
