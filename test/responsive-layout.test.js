import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const VIEWS = join(import.meta.dirname, '..', 'views');
const CSS = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');

// Plain string searches throughout: a selector built into a regex is easy to
// escape wrongly and then silently match nothing.
function mediaBlock(query) {
  const start = CSS.indexOf(`@media ${query} {`);
  assert.ok(start !== -1, `no @media ${query} block`);
  let depth = 0;
  for (let at = CSS.indexOf('{', start); at < CSS.length; at += 1) {
    if (CSS[at] === '{') depth += 1;
    if (CSS[at] === '}') {
      depth -= 1;
      if (depth === 0) return CSS.slice(start, at + 1);
    }
  }
  return assert.fail(`@media ${query} is never closed`);
}

function rule(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start !== -1, `no rule for "${selector.trim()}"`);
  return css.slice(start, css.indexOf('}', start));
}

const NARROW = '(max-width: 900px)';

test('on a phone or a narrow window the till panes stack, and tiles sit two or more a row', () => {
  const narrow = mediaBlock(NARROW);
  // minmax(0, ...): a bare 1fr column will not shrink below the cart table's
  // fixed widths, and pushed the whole till past the edge of a phone.
  assert.ok(rule(narrow, '  .layout').includes('grid-template-columns: minmax(0, 1fr);'), 'one column');
  assert.ok(rule(narrow, '  .tiles').includes('minmax(8rem, 1fr)'), 'tiles small enough to pair up');
});

test('a wide table scrolls inside its own box on a narrow screen, not the whole page', () => {
  // A wrapper, not display: block on the table itself: that stopped a short
  // table stretching across the screen.
  assert.ok(rule(CSS, '\n.table-scroll').includes('overflow-x: auto;'));
  for (const view of everyView()) {
    const source = readFileSync(view, 'utf8');
    for (const [at] of [...source.matchAll(/<table/g)].map((found) => [found.index])) {
      assert.ok(source.slice(0, at).endsWith('<div class="table-scroll">'), `${relative(VIEWS, view)}: a table without its scroll box`);
    }
  }
});

test('a cart line price stays readable on a narrow screen instead of being squeezed', () => {
  // Shrunk to fit a phone, the price box showed "R 17" for R17.50.
  assert.ok(rule(mediaBlock(NARROW), '  .cart .money-field--inline').includes('min-width: 7rem;'));
});

test('the cart gives its room to the item name, not the line number', () => {
  // A fixed table takes its widths from the heading row, and widths by column
  // position went to the wrong column when the # column was added.
  assert.ok(!CSS.includes('.cart th:nth-child'), 'cart widths by position');
  assert.ok(rule(CSS, '\n.cart .item-no').includes('width: 2.5rem;'));
  // 5rem left the number hidden behind the spinner arrows.
  assert.ok(rule(CSS, '\n.cart .qty-col').includes('width: 7rem;'));
  // The fixed columns alone are wider than a phone; without a floor the item
  // name was crushed to nothing instead of the cart scrolling in its box.
  assert.ok(rule(CSS, '\n.cart').includes('min-width: 36rem;'));
  const till = readFileSync(join(VIEWS, 'till', 'index.ejs'), 'utf8');
  const headings = till.split('<table class="cart">').slice(1).map((table) => table.slice(0, table.indexOf('</tr>')));
  assert.equal(headings.length, 2);
  for (const heading of headings) {
    assert.ok(heading.includes('<th class="item-no">#</th>'), 'the # heading is narrow');
    assert.ok(heading.includes(`<th class="qty-col"><%= t('till.qty') %></th>`), 'the quantity heading is narrow');
  }
});

test('the till bar wraps instead of running off the screen', () => {
  assert.ok(rule(CSS, '\n.till-nav').includes('flex-wrap: wrap;'));
  assert.ok(rule(CSS, '\n.till-nav a').includes('white-space: nowrap;'), 'a link never breaks in two');
});

test('every field is the same width, whatever its label says', () => {
  // An inline-block label shrinks to its text, and the field inside it with it.
  assert.ok(rule(CSS, '\nlabel').includes('display: block;'));
});

function everyView(directory = VIEWS) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? entry.name === 'partials'
        ? []
        : everyView(join(directory, entry.name))
      : entry.name.endsWith('.ejs')
        ? [join(directory, entry.name)]
        : []
  );
}

// Signing in and setting up come before any other screen, and the till has
// its own bar of links.
const NO_WAY_BACK = ['login.ejs', 'setup.ejs', join('till', 'index.ejs')];

test('every screen starts with its way back, above anything to fill in or read down', () => {
  for (const view of everyView()) {
    const name = relative(VIEWS, view);
    if (NO_WAY_BACK.includes(name)) continue;
    const source = readFileSync(view, 'utf8');
    const back = source.indexOf('">←');
    assert.ok(back !== -1, `${name} has no ← link`);
    for (const tag of ['<form', '<table']) {
      const first = source.indexOf(tag);
      if (first !== -1) assert.ok(back < first, `${name}: the ← link comes after the first ${tag}`);
    }
  }
});

test('the till bar is in groups: selling, then stock, then running the shop', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createUser(db, { name: 'Ayesha', pin: '4826', role: 'owner' });
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const signedIn = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ayesha', pin: '4826' }),
      redirect: 'manual',
    });
    const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0];
    const html = await (await fetch(`${base}/till`, { headers: { cookie } })).text();
    const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    const links = nav.split('href="').slice(1).map((part) => part.slice(0, part.indexOf('"')));

    assert.deepEqual(links, [
      '/till', '/sales', '/credit', '/report',
      '/products', '/prices', '/stock', '/purchases',
      '/users', '/audit', '/backup', '/settings', '/checks',
    ]);
  } finally {
    server.close();
    await once(server, 'close');
    db.close();
  }
});
