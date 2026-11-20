import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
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

  const bread = createProduct(db, { name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1750 });
  addBarcode(db, bread, '6001111111111');
  // Prices that do not land on 5c, to exercise the cash rounding.
  const oddUp = createProduct(db, { name: 'Odd loaf', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1748, tile_order: 1 });
  const oddDown = createProduct(db, { name: 'Odder loaf', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1747, tile_order: 2 });
  const hamper = createProduct(db, { name: 'Hamper', sell_by: 'EACH', vat_code: 'STD', price_cents: 10000, tile_order: 3 });

  const cashier = createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  const manager = createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });

  return { db, bread, oddUp, oddDown, hamper, cashier, manager };
}

async function startApp(db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  signedIn = await loginAs(base, 'Suraya', '1111');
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

async function loginAs(base, name, pin) {
  // Signing in carries no cookie of its own: whatever the last app handed out
  // has nothing to do with this one.
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const page = async (base) => (await fetch(`${base}/till`, { headers: { cookie: signedIn } })).text();
const morePage = async (base) =>
  (await fetch(`${base}/till/more`, { headers: { cookie: signedIn } })).text();
const rows = (db, sql) => db.prepare(sql).all();

async function confirmCard(base, cookie, fields = {}) {
  await post(base, '/till/pay', { method: 'CARD', ...fields }, cookie);
  return post(base, '/till/pay', { method: 'CARD', card_ok: '1', ...fields }, cookie);
}

test('cash for the exact total completes the sale', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    const paid = await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    assert.equal(paid.status, 302);
    const sale = db.prepare('SELECT user_id, total_cents, status FROM sales').get();
    assert.deepEqual(sale, { user_id: cashier, total_cents: 1750, status: 'COMPLETE' });
    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments'), [
      { method: 'CASH', amount_cents: 1750 },
    ]);
    assert.match(await page(base), /R0\.00/, 'no change owed on exact money');
  } finally {
    await stopApp(server, db);
  }
});

test('a typed cash amount larger than the total is change, not a note tap', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '70.00' }, cookie);
    assert.match(await page(base), /id="change"[\s\S]{0,160}?R52\.50/, 'change from R70 on R17.50');
  } finally {
    await stopApp(server, db);
  }
});

test('a cash total rounds to the nearest 5c, recorded as its own line', async () => {
  const { db, oddUp, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(oddUp) }); // 1748
    await post(base, '/till/pay', { method: 'CASH', amount: '17.50' }, cookie);

    assert.equal(db.prepare('SELECT total_cents FROM sales').get().total_cents, 1748);
    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments'), [
      { method: 'CASH', amount_cents: 1750 },
    ]);
    assert.deepEqual(
      rows(db, 'SELECT type, amount_cents, authorised_by FROM adjustments'),
      [{ type: 'ROUNDING', amount_cents: -2, authorised_by: cashier }],
      'the 2c collected extra is its own line, so cash-up reconciles'
    );
  } finally {
    await stopApp(server, db);
  }
});

test('rounding goes down as well as up', async () => {
  const { db, oddDown } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(oddDown) }); // 1747
    await post(base, '/till/pay', { method: 'CASH', amount: '17.45' }, cookie);

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments'), [
      { method: 'CASH', amount_cents: 1745 },
    ]);
    assert.equal(db.prepare('SELECT amount_cents FROM adjustments').get().amount_cents, 2);
  } finally {
    await stopApp(server, db);
  }
});

test('card stays exact to the cent, with no rounding line', async () => {
  const { db, oddUp } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(oddUp) });
    await confirmCard(base, cookie);

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments'), [
      { method: 'CARD', amount_cents: 1748 },
    ]);
    assert.equal(rows(db, 'SELECT * FROM adjustments').length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a split payment recalculates the remaining balance', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(hamper) }); // R100

    await confirmCard(base, cookie, { amount: '60.00' });
    assert.match(await page(base), /id="remaining"[\s\S]{0,120}?R40\.00/, 'the balance recalculated');
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0, 'nothing recorded yet');

    await post(base, '/till/pay', { method: 'CASH', amount: '50.00' }, cookie);

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments ORDER BY id'), [
      { method: 'CARD', amount_cents: 6000 },
      { method: 'CASH', amount_cents: 4000 },
    ]);
    assert.match(await page(base), /id="change"[\s\S]{0,160}?R10\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('cash can come first in a split, held as a part payment', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(hamper) });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie); // R20 of R100

    assert.match(await page(base), /id="remaining"[\s\S]{0,120}?R80\.00/);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);

    await post(base, '/till/pay', { method: 'EFT' }, cookie); // blank amount = the rest

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments ORDER BY id'), [
      { method: 'CASH', amount_cents: 2000 },
      { method: 'EFT', amount_cents: 8000 },
    ]);
    assert.equal(rows(db, 'SELECT * FROM adjustments').length, 0, 'no rounding on a part payment');
  } finally {
    await stopApp(server, db);
  }
});

test('a card payment beyond what is owed is refused', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    const over = await post(base, '/till/pay', { method: 'CARD', amount: '200.00' }, cookie);
    assert.equal(over.status, 400);
    const junk = await post(base, '/till/pay', { method: 'CARD', amount: 'lots' }, cookie);
    assert.equal(junk.status, 400);

    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.match(await page(base), /id="total"[\s\S]{0,80}?R17\.50/, 'nothing was taken');
  } finally {
    await stopApp(server, db);
  }
});

test('paying needs a signed-in cashier', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });
    // Deliberately no cookie: this is the request that must be refused.
    const paid = await post(base, '/till/pay', { method: 'CASH' }, '');

    // The guard on the whole till turns the request away before /pay reaches
    // its own refusal, so signing in is now demanded at the door.
    assert.equal(paid.status, 302);
    assert.equal(paid.headers.get('location'), '/login');
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a discount needs a reason', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    const refused = await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '5.00', reason: '  ' }, cookie);

    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM adjustments').length, 0);
  } finally {
    await stopApp(server, db);
  }
});

test('a round-down does not demand a reason', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' }); // 1750

    await post(base, '/till/adjust', { type: 'ROUNDING', amount: '1.50', reason: '' }, cookie);

    assert.match(await page(base), /id="remaining"[\s\S]{0,120}?R16\.00/);
    // Not yet in the database: adjustments are written with the sale.
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);

    await post(base, '/till/pay', { method: 'CASH', amount: '16.00' }, cookie);
  } finally {
    await stopApp(server, db);
  }
});

test('a giveaway with a reason settles the whole sale with no payment', async () => {
  const { db, cashier } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    await post(base, '/till/adjust', { type: 'GIVEAWAY', amount: '17.50', reason: 'Bread for gogo' }, cookie);

    const sale = db.prepare('SELECT total_cents, status FROM sales').get();
    assert.deepEqual(sale, { total_cents: 1750, status: 'COMPLETE' });
    assert.equal(rows(db, 'SELECT * FROM payments').length, 0);
    assert.deepEqual(rows(db, 'SELECT type, amount_cents, reason, authorised_by FROM adjustments'), [
      { type: 'GIVEAWAY', amount_cents: 1750, reason: 'Bread for gogo', authorised_by: cashier },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('an adjustment at the threshold needs a manager PIN', async () => {
  const { db, hamper, manager } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(hamper) }); // R100

    // R25 is over the R20 threshold. The cashier alone is refused,
    // and so is a wrong manager PIN.
    const alone = await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '25.00', reason: 'Bulk' }, cookie);
    assert.equal(alone.status, 401);
    const wrong = await post(
      base,
      '/till/adjust',
      { type: 'DISCOUNT', amount: '25.00', reason: 'Bulk', manager_name: 'Mo', manager_pin: '0000' },
      cookie
    );
    assert.equal(wrong.status, 401);
    assert.equal(rows(db, 'SELECT * FROM adjustments').length, 0);

    await post(
      base,
      '/till/adjust',
      { type: 'DISCOUNT', amount: '25.00', reason: 'Bulk', manager_name: 'Mo', manager_pin: '9999' },
      cookie
    );
    await confirmCard(base, cookie);

    assert.deepEqual(rows(db, 'SELECT type, amount_cents, authorised_by FROM adjustments'), [
      { type: 'DISCOUNT', amount_cents: 2500, authorised_by: manager },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('hold parks the sale and recall brings it back', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    await post(base, '/till/hold', {}, cookie);
    let html = await page(base);
    assert.doesNotMatch(html, /Brown bread<\/td>/, 'the cart is clear for the next customer');
    assert.match(await morePage(base), /\/till\/recall\/1"/, 'and the held sale is offered back on More');

    await post(base, '/till/recall/1', {}, cookie);
    html = await page(base);
    assert.match(html, /Brown bread/);
    assert.match(html, /id="total"[\s\S]{0,80}?R17\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('recall refuses to land on top of a live sale', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/hold', {}, cookie);
    await post(base, '/till/add', { product_id: String(hamper) });

    const refused = await post(base, '/till/recall/1', {}, cookie);

    assert.equal(refused.status, 400);
    assert.match(await page(base), /Hamper/, 'the live sale is untouched');
  } finally {
    await stopApp(server, db);
  }
});

test('void abandons the sale without a trace', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await confirmCard(base, cookie, { amount: '10.00' });

    await post(base, '/till/void', {}, cookie);

    assert.match(await page(base), /id="total"[\s\S]{0,80}?R0\.00/);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.equal(rows(db, 'SELECT * FROM payments').length, 0, 'the part payment died with it');
  } finally {
    await stopApp(server, db);
  }
});

test('the till has no note buttons to tap', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await page(base);
    assert.doesNotMatch(html, /class="quick-cash"/);
    assert.doesNotMatch(html, /action="\/till\/tender"/);
    assert.match(html, /id="amount"/, 'they type what was handed over instead');
  } finally {
    await stopApp(server, db);
  }
});

test('a typed cash amount is what they handed over', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' }); // R17.50

    // R25 as a note plus coins: no combination of buttons makes it.
    await post(base, '/till/pay', { method: 'CASH', amount: '25.00' }, cookie);

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments'), [
      { method: 'CASH', amount_cents: 1750 },
    ]);
    assert.match(await page(base), /id="change"[\s\S]{0,200}?R7\.50/, 'change from R25');
  } finally {
    await stopApp(server, db);
  }
});

test('a typed cash amount short of the total is a part payment', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(hamper) }); // R100

    // The case that was impossible before: R25 in mixed cash toward a split.
    await post(base, '/till/pay', { method: 'CASH', amount: '25.00' }, cookie);

    // Held in the open sale, not yet in the database — nothing is written
    // until the sale balances.
    assert.match(await page(base), /id="remaining"[\s\S]{0,120}?R75\.00/);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0, 'the sale is still open');

    await post(base, '/till/pay', { method: 'EFT' }, cookie);

    assert.deepEqual(rows(db, 'SELECT method, amount_cents FROM payments ORDER BY id'), [
      { method: 'CASH', amount_cents: 2500 },
      { method: 'EFT', amount_cents: 7500 },
    ]);
  } finally {
    await stopApp(server, db);
  }
});

test('blank Cash is refused until they type what the customer handed over', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/add', { product_id: String(hamper) });
    const refused = await post(base, '/till/pay', { method: 'CASH' }, cookie);
    const html = await refused.text();

    assert.equal(refused.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.match(html, /Type how much the customer handed you/);
  } finally {
    await stopApp(server, db);
  }
});

test('an unreadable or zero cash amount is refused, tendering nothing', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    for (const amount of ['abc', '0', '0.00', '-5.00', '1.234']) {
      const refused = await post(base, '/till/pay', { method: 'CASH', amount }, cookie);
      assert.equal(refused.status, 400, `"${amount}" must be refused`);
    }

    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.equal(rows(db, 'SELECT * FROM payments').length, 0);
    assert.match(await page(base), /id="total"[\s\S]{0,80}?R17\.50/, 'nothing was taken');
  } finally {
    await stopApp(server, db);
  }
});

test('an empty They gave box on Cash is refused the same way', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });

    const paid = await post(base, '/till/pay', { method: 'CASH', amount: '' }, cookie);

    assert.equal(paid.status, 400);
    assert.equal(rows(db, 'SELECT * FROM sales').length, 0);
    assert.match(await paid.text(), /Type how much the customer handed you/);
  } finally {
    await stopApp(server, db);
  }
});

test('the completed sale shrinks the empty total and shouts the change', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const html = await page(base);

    assert.match(html, /class="total settled"/, 'the R0.00 total steps back');
    assert.match(html, /id="change"[\s\S]{0,200}?R2\.50/);
  } finally {
    await stopApp(server, db);
  }
});

test('a live sale keeps the total large', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });

    const html = await page(base);
    assert.doesNotMatch(html, /class="total settled"/, 'nothing has been settled yet');
  } finally {
    await stopApp(server, db);
  }
});

test('a held sale is labelled in words, not punctuation soup', async () => {
  const { db, hamper } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/hold', {}, cookie);

    const one = await morePage(base);
    assert.match(one, /1 item: Brown bread/);
    assert.doesNotMatch(one, /×\s*\//, 'no stray times-slash');

    // A second held sale, this one with two lines, to check the plural.
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/add', { product_id: String(hamper) });
    await post(base, '/till/hold', {}, cookie);

    assert.match(await morePage(base), /2 items: Brown bread, Hamper/);
  } finally {
    await stopApp(server, db);
  }
});

test('the void button for the sale just rung up is one tap away on More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await loginAs(base, 'Suraya', '1111');
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const html = await morePage(base);
    const saleId = db.prepare('SELECT id FROM sales').get().id;

    assert.match(html, new RegExp(`/sales/${saleId}/void`), 'the void form is on More');
    const folded = html.match(/<details[\s\S]*?<\/details>/g) ?? [];
    for (const block of folded) {
      assert.doesNotMatch(block, /\/void/, 'and not tucked inside a fold');
    }
  } finally {
    await stopApp(server, db);
  }
});
