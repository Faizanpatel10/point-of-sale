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
const CSS = () => readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');
const SCRIPT = () => readFileSync(join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');

// The till turns anyone without a session away to /login, so a fixture that
// wants the page rendered needs a cashier to be on shift first.
async function signIn(db, base) {
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  const response = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Suraya', pin: '1111' }),
    redirect: 'manual',
  });
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

async function tillPage() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const cookie = await signIn(db, base);
  const html = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
  server.close();
  await once(server, 'close');
  db.close();
  return html;
}

test('the till is two panes: the sale, then what to do about it', async () => {
  const html = await tillPage();

  const cart = html.indexOf('cart-pane');
  const actions = html.indexOf('action-pane');
  assert.ok(cart !== -1 && actions !== -1, 'both panes exist');
  assert.ok(cart < actions);
  assert.equal(html.indexOf('tiles-pane'), -1, 'the tile grid pane is gone');

  // The total lives in the cart pane, where the customer can see it.
  assert.ok(cart < html.indexOf('id="total"') && html.indexOf('id="total"') < actions);
});

test('the cart takes two thirds of the width, the actions the rest', () => {
  // The sale itself is what the cashier and the customer both look at.
  // Read by string search, not a regex: escaping this through a shell has
  // twice produced a pattern that silently could not match.
  const layout = CSS().slice(CSS().indexOf('.layout {'));
  assert.ok(
    layout.slice(0, layout.indexOf('}')).includes('grid-template-columns: 2fr 1fr;'),
    'the cart pane is twice the width of the actions pane'
  );
});

test('Pay is green and on the till; Void is red and a page away', async () => {
  const html = await tillPage();

  assert.match(html, /class="pay /, 'the pay buttons are on the till');
  // Void is not merely non-adjacent now, it is not on this screen at all.
  assert.doesNotMatch(html, /class="void"/);

  const css = CSS();
  assert.match(css, /\.pay\s*{[^}]*var\(--accent\)/, 'pay wears the green');
  assert.match(css, /\.void\s*{[^}]*var\(--alarm\)/, 'void wears the red');
});

test('every till button meets the 48px touch target, pay and keypad larger', () => {
  const css = CSS();

  assert.match(css, /\.till button\s*{[^}]*min-height:\s*48px/);
  assert.match(css, /\.keypad button\s*{[^}]*min-height:\s*56px/);
  assert.match(css, /\.pay\s*{[^}]*min-height:\s*64px/);
});

test('scans are caught by a timing-based global listener, not a focused box', async () => {
  const html = await tillPage();
  const script = SCRIPT();

  // The listener lives on the document, so it keeps working while a dialog
  // or any input has focus — the case the old approach lost scans in.
  assert.match(html, /<script src="\/app\.js"/);
  assert.match(script, /document\.addEventListener\('keydown'/);
  assert.match(html, /id="entry-form"/, 'with a form for it to submit');

  // The separate barcode box is gone entirely: there is one input now, and
  // the listener only takes over when the cursor is somewhere else.
  assert.doesNotMatch(html, /name="barcode"/);
  assert.match(script, /document\.activeElement !== entry/, 'it defers to the box when focused');
});

// Pull a font-size in rem out of a CSS rule, so these compare what the eye
// actually sees rather than asserting a magic number.
function fontRem(css, selector) {
  // Plain string search for the selector, then a literal regex for the size:
  // building the selector into a regex would need escaping that is easy to
  // get silently wrong.
  const start = css.indexOf(`${selector} {`);
  assert.ok(start !== -1, `no rule for ${selector}`);
  const found = /font-size:\s*([\d.]+)rem/.exec(css.slice(start, css.indexOf('}', start)));
  assert.ok(found, `no font-size in ${selector}`);
  return Number.parseFloat(found[1]);
}

test('once a sale completes the change is the biggest thing on screen', () => {
  const css = CSS();

  const change = fontRem(css, '.change');
  const liveTotal = fontRem(css, '.till .total');
  const settledTotal = fontRem(css, '.till .total.settled');

  // The cart is empty and its total reads R0.00. If that stays the largest
  // number, the cashier reads zero and hands back nothing.
  assert.ok(change > settledTotal, `change ${change}rem must beat the settled total ${settledTotal}rem`);
  assert.ok(change > liveTotal, `change ${change}rem must beat even a live total ${liveTotal}rem`);
  assert.ok(settledTotal < liveTotal, 'and the spent total steps back');
});

test('a cart line has a bare quantity field and no Change button', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const { createProduct, addBarcode } = await import('../src/lib/products.js');
  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');

  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const cookie = await signIn(db, base);

    await fetch(`${base}/till/enter`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      body: new URLSearchParams({ entry: '6001111111111' }),
      redirect: 'manual',
    });

    const html = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    const row = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));

    assert.match(row, /name="qty"/, 'the quantity is still editable in place');
    assert.match(row, /action="\/till\/line\/0"/);
    // One tap to retype, none to confirm. The button was a second tap on the
    // busiest row of the busiest screen.
    assert.doesNotMatch(row, /<button[^>]*>\s*Change/, 'no per-line Change button');

    // Typing a number and moving on has to save it, or the edit is silently lost.
    assert.match(html, /<script src="\/app\.js"/);
    assert.match(SCRIPT(), /addEventListener\('change'/, 'the field submits when it changes');
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

test('Past sales is visible on the till without hunting for it', async () => {
  const html = await tillPage();

  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  assert.ok(nav.length > 0, 'the till has a nav bar');
  assert.match(nav, /href="\/sales"/, 'Past sales is in it');
  assert.match(nav, /href="\/products"/, 'and so is the catalogue');
});

test('the till identifies the signed-in person and keeps Change my PIN under More', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const cookie = await signIn(db, base);
    const till = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    const nav = till.slice(till.indexOf('<nav'), till.indexOf('</nav>'));
    assert.match(nav, /Suraya\s+\(Cashier\)/, 'the cashier can see whose account is in use');
    assert.doesNotMatch(nav, /href="\/account\/pin"/, 'PIN changes are not on the main till');

    const more = await (await fetch(`${base}/till/more`, { headers: { cookie } })).text();
    assert.match(more, /href="\/account\/pin"/, 'Change my PIN is available under More');
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});

test('the R sits beside the digits, not on top of them', () => {
  const css = CSS();
  const start = css.indexOf('\n.money-prefix {');
  assert.ok(start !== -1, 'the R has its own rule');
  const rule = css.slice(start, css.indexOf('}', start));
  assert.ok(
    !rule.includes('position: absolute'),
    'an overlay R hides the first digit of what was typed'
  );
});

test('a cart line amount fits in its cell', () => {
  const css = CSS();

  assert.ok(css.includes('.cart {'), 'the cart table has its own rule');
  const cart = css.slice(css.indexOf('.cart {'));
  assert.ok(
    cart.slice(0, cart.indexOf('}')).includes('table-layout: fixed'),
    'columns share the width instead of shoving the price out of the cell'
  );
  assert.ok(css.includes('.cart .money-field--inline'), 'and the line price is sized to that cell');
});

test('nothing on the till hides behind a collapsed section', async () => {
  const html = await tillPage();

  // A first-time cashier does not know to open a fold. Adjustments used to
  // live in one too.
  const folded = html.match(/<details[\s\S]*?<\/details>/g) ?? [];
  for (const block of folded) {
    assert.doesNotMatch(block, /\/void/, 'Void must not be folded away');
    assert.doesNotMatch(block, /\/till\/adjust/, 'nor the adjustment buttons');
  }
});
