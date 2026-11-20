import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createProduct } from '../src/lib/products.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const VIEWS = join(import.meta.dirname, '..', 'views');

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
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

// Every screen under views/. A partial is a piece of a screen, not one of its own.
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

test('the stylesheet is served by the app itself', async () => {
  const db = shop();
  const { server, base } = await startApp(db);

  try {
    const response = await fetch(`${base}/style.css`);

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/css/);
    assert.ok((await response.text()).length > 0);
  } finally {
    await stopApp(server, db);
  }
});

test('every view links the stylesheet, and none reaches outside the shop for it', () => {
  const views = everyView();
  assert.ok(views.length >= 7, `expected to find the views, found ${views.length}`);

  for (const view of views) {
    const source = readFileSync(view, 'utf8');
    assert.match(source, /href="\/style\.css"/, `${view} has no stylesheet`);
    // The shop's internet goes down. A font or sheet from a CDN would leave
    // the till unstyled exactly when it is busiest.
    assert.doesNotMatch(source, /https?:\/\//, `${view} loads something remote`);
  }
});

test('the stylesheet itself pulls nothing in from elsewhere', () => {
  const css = readFileSync(join(import.meta.dirname, '..', 'public', 'style.css'), 'utf8');

  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /https?:\/\//);
  assert.doesNotMatch(css, /url\(/, 'no remote fonts or images');
});
