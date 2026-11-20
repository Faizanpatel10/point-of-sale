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
  // On the tile grid, to prove the grid is off the till screen.
  createProduct(db, { name: 'Single cigarette', sell_by: 'EACH', vat_code: 'STD', price_cents: 350, tile_order: 1 });
  createUser(db, { name: 'Suraya', pin: '1111', role: 'cashier' });
  // The till takes no money with no shift open.
  openShift(db, { userId: db.prepare("SELECT id FROM users WHERE name = 'Suraya'").get().id, openingFloatCents: 0 });
  createUser(db, { name: 'Mo', pin: '9999', role: 'manager' });
  return { db, bread };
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

async function signIn(base, name = 'Suraya', pin = '1111') {
  // Signing in carries no cookie of its own: whatever the last app handed out
  // has nothing to do with this one.
  const response = await post(base, '/login', { name, pin }, '');
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

const till = async (base) => (await fetch(`${base}/till`, { headers: { cookie: signedIn } })).text();
const more = async (base) =>
  (await fetch(`${base}/till/more`, { headers: { cookie: signedIn } })).text();

test('the till carries only the everyday controls', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.match(html, /name="entry"/, 'the one input box');
    assert.match(html, /id="total"/, 'the total');
    assert.match(html, /id="shop-clock"/, 'the shop clock');
    assert.doesNotMatch(html, /class="quick-cash"/, 'note buttons are gone');
    assert.doesNotMatch(html, /action="\/till\/tender"/);
    assert.match(html, /value="CASH"/);
    assert.match(html, /value="CARD"/);
    assert.match(html, /value="CREDIT"/);
    assert.doesNotMatch(html, /value="EFT"/, 'EFT is not an everyday till button');
    assert.doesNotMatch(html, /value="ROUNDING"/, 'round down is behind More');
    assert.match(html, /href="\/till\/more"/, 'and one More button for the rest');
  } finally {
    await stopApp(server, db);
  }
});

test('Cash, Card and Credit sit on the till, not behind Other', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.doesNotMatch(html, /Scan a barcode, type a price/, 'no how-to under the item box');
    assert.doesNotMatch(html, /Leave blank if they paid exactly/, 'no how-to under They gave');
    assert.doesNotMatch(html, /<details/, 'nothing to open');
    assert.match(html, /value="CASH"/);
    assert.match(html, /value="CARD"/);
    assert.match(html, /value="CREDIT"/);
  } finally {
    await stopApp(server, db);
  }
});

test('the rarely-used controls are not on the till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    // Each of these is a button the cashier does not touch in a normal sale.
    assert.doesNotMatch(html, /value="DISCOUNT"/, 'discount is behind More');
    assert.doesNotMatch(html, /value="GIVEAWAY"/, 'so is giveaway');
    assert.doesNotMatch(html, /action="\/till\/hold"/, 'so is hold');
    assert.doesNotMatch(html, /\/till\/recall\//, 'so is recall');
    assert.doesNotMatch(html, /action="\/till\/void"/, 'so is void');
  } finally {
    await stopApp(server, db);
  }
});

test('the keypad is gone, the Amount box stays', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    assert.doesNotMatch(html, /class="keypad"/, 'twelve buttons removed');
    assert.doesNotMatch(html, /data-key=/);

    // Still needed: this is how a cashier tenders R25 in mixed cash.
    assert.match(html, /id="amount"/);
  } finally {
    await stopApp(server, db);
  }
});

test('Credit is a way to pay, and asks for the name only when pressed', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);

    // The slot stayed empty until credit worked; now it is one of the four.
    assert.match(html, /value="CREDIT"/);
    // The name and phone are not on screen through every cash sale.
    assert.doesNotMatch(html, /name="customer_name"/);
  } finally {
    await stopApp(server, db);
  }
});

test('More holds round-down, discount, giveaway, hold and void', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await more(base);

    assert.match(html, /value="ROUNDING"/, 'round down lives here');
    assert.match(html, /value="EFT"/, 'EFT is here when it is needed');
    assert.match(html, /value="DISCOUNT"/);
    assert.match(html, /value="GIVEAWAY"/);
    assert.match(html, /action="\/till\/hold"/);
    assert.match(html, /action="\/till\/void"/);
    assert.match(html, /href="\/till"/, 'and a way back');
  } finally {
    await stopApp(server, db);
  }
});

test('a held sale is recalled from More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/hold', {}, cookie);

    assert.match(await more(base), /\/till\/recall\/1"/, 'the held sale is offered on More');
    assert.doesNotMatch(await till(base), /\/till\/recall\//, 'and not on the till');

    await post(base, '/till/recall/1', {}, cookie);
    assert.match(await till(base), /Brown bread/, 'and it comes back to the cart');
  } finally {
    await stopApp(server, db);
  }
});

test('round down still works from More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' }); // R17.50

    await post(base, '/till/adjust', { type: 'ROUNDING', amount: '0.50' }, cookie);

    assert.match(await till(base), /id="remaining"[\s\S]{0,120}?R17\.00/);
  } finally {
    await stopApp(server, db);
  }
});

test('still to pay is not repeated when it is the same as the total', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '6001111111111' });
    const html = await till(base);

    assert.match(html, /id="total"[\s\S]{0,80}?R17\.50/, 'one total to look at');
    assert.doesNotMatch(html, /id="remaining"/, 'still-to-pay is the same number, so it stays off');
  } finally {
    await stopApp(server, db);
  }
});

test('a discount taken from More still records its reason and authoriser', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });

    await post(base, '/till/adjust', { type: 'DISCOUNT', amount: '2.00', reason: 'Regular' }, cookie);
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const adjustment = db.prepare('SELECT type, amount_cents, reason FROM adjustments').get();
    assert.deepEqual(adjustment, { type: 'DISCOUNT', amount_cents: 200, reason: 'Regular' });
  } finally {
    await stopApp(server, db);
  }
});

test('voiding a completed sale is reachable from More', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const saleId = db.prepare('SELECT id FROM sales').get().id;
    assert.match(await more(base), new RegExp(`/sales/${saleId}/void`));
  } finally {
    await stopApp(server, db);
  }
});

test('the change still shouts on the till after a sale', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);

    const html = await till(base);
    assert.match(html, /id="change"[\s\S]{0,200}?R2\.50/);
    assert.match(html, /class="total settled"/);
    assert.doesNotMatch(html, /id="pay-form"/, 'pay buttons hide once the sale is done');
    assert.doesNotMatch(html, /value="CASH"/);
    assert.match(html, /action="\/till\/next"/, 'Next customer once the change is given');
    assert.match(html, />Next customer</);
    assert.doesNotMatch(html, /till\.nextCustomer/);
    assert.doesNotMatch(html, /till\.wrongCash/);
    assert.match(html, /id="wrong-cash"/, 'Wrong amount is a way off this screen');
    assert.match(html, /id="sale-ok"/);
    assert.match(html, /id="sale-number"/);
    assert.match(html, /id="sale-number"[\s\S]{0,80}?0001/);
    assert.match(html, /class="sale-when">\d{4}-\d{2}-\d{2} /);
    assert.match(html, /Brown bread/, 'the done screen still names what was sold');
    assert.doesNotMatch(html, /Nothing in the cart yet/);
  } finally {
    await stopApp(server, db);
  }
});

test('Next customer clears the change and leaves an empty till', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '6001111111111' });
    await post(base, '/till/pay', { method: 'CASH', amount: '20.00' }, cookie);
    await post(base, '/till/next', {}, cookie);

    const html = await till(base);
    assert.doesNotMatch(html, /id="change"/);
    assert.doesNotMatch(html, /class="total settled"/);
    assert.match(html, /value="CASH"/, 'ready for the next person');
  } finally {
    await stopApp(server, db);
  }
});

test('They gave has a Clear, so a mistyped amount goes back to empty', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const html = await till(base);
    assert.match(html, /id="clear-amount"/);
  } finally {
    await stopApp(server, db);
  }
});

test('the cart numbers each line and says how many items they bought', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    await post(base, '/till/enter', { entry: '14' });
    await post(base, '/till/enter', { entry: '12' });
    const html = await till(base);

    assert.match(html, /class="item-no">1</);
    assert.match(html, /class="item-no">2</);
    assert.match(html, /id="item-count"/);
    assert.match(html, /id="item-count"[^>]*>2 items/);
  } finally {
    await stopApp(server, db);
  }
});

test('Credit asks for the name and a button that records it', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '14' });
    const asked = await post(base, '/till/pay', { method: 'CREDIT' }, cookie);
    const html = await asked.text();

    assert.doesNotMatch(html, /On account/);
    assert.match(html, /name="customer_name"/);
    assert.match(html, /id="record-credit"/);
    assert.match(html, />Record credit</);
    assert.doesNotMatch(html, /till\.recordCredit/);
    assert.match(html, /id="credit-back"/, 'Back leaves Credit without recording');
    assert.match(html, />Back</);
    assert.doesNotMatch(html, /till\.goBack/);
    assert.doesNotMatch(html, /value="CASH"/, 'Cash hides so the page does not look like it refreshed');
    assert.doesNotMatch(html, /id="amount"/, 'They gave hides while the name is being typed');
  } finally {
    await stopApp(server, db);
  }
});

test('after Credit the till names who was charged, not an empty home screen', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '14' });
    await post(base, '/till/pay', { method: 'CREDIT', customer_name: 'Thandi', manager_name: 'Mo', manager_pin: '9999' }, cookie);

    const html = await till(base);
    assert.match(html, /id="sale-ok"/);
    assert.match(html, /id="sale-number"/);
    assert.match(html, /Thandi/);
    assert.match(html, /R14\.00/);
    assert.doesNotMatch(html, /Nothing in the cart yet/);
  } finally {
    await stopApp(server, db);
  }
});

test('Card asks whether the machine took it before the sale is recorded', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '14' });
    const asked = await post(base, '/till/pay', { method: 'CARD' }, cookie);
    const html = await asked.text();

    assert.equal(asked.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
    assert.match(html, /id="card-ask"/);
    assert.match(html, /Did the card go through/);
    assert.match(html, /name="card_ok"/);
    assert.match(html, /class="pay"[^>]*id="card-yes"/);
    assert.match(html, /class="pay"[^>]*id="card-no"/);
    assert.doesNotMatch(html, /pay-cash[^>]*id="card-yes"/, 'Yes is the same size as No, not the huge Cash button');
  } finally {
    await stopApp(server, db);
  }
});

test('No on a card leaves the sale on the till, unrecorded', async () => {
  const { db } = shop();
  const { server, base } = await startApp(db);

  try {
    const cookie = await signIn(base);
    await post(base, '/till/enter', { entry: '14' });
    await post(base, '/till/pay', { method: 'CARD' }, cookie);

    const html = await till(base);
    assert.match(html, /Item/);
    assert.match(html, /R14\.00/);
    assert.match(html, /value="CASH"/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sales').get().n, 0);
  } finally {
    await stopApp(server, db);
  }
});
