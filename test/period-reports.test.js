import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { createProduct } from '../src/lib/products.js';
import { addLine } from '../src/lib/cart.js';
import { completeSale } from '../src/lib/sales.js';
import { receiveStock } from '../src/lib/stock.js';
import { findOrCreateCustomer, recordPayment } from '../src/lib/credit.js';
import { changeProductPrice } from '../src/lib/prices.js';
import { findOrCreateSupplier, recordPurchase } from '../src/lib/purchases.js';
import { periodReport, priceHistoryReport } from '../src/lib/report.js';
import { createApp } from '../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

async function start(db) {
  const server = createApp(db).listen(0);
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

test('periodReport calculates gross margin, credit issued vs collected, supplier spend, and slow movers in integer cents', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });

  const breadId = createProduct(db, {
    name: 'Brown bread',
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 1200,
    price_cents: 1600,
  });
  const slowId = createProduct(db, {
    name: 'Dusty candles',
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 500,
    price_cents: 1000,
  });
  receiveStock(db, { productId: slowId, qty: 12, userId: owner, now: new Date('2026-11-18T09:00:00+02:00') });

  const bread = { id: breadId, name: 'Brown bread', sell_by: 'EACH', vat_code: 'ZER', price_cents: 1600 };

  // Supplier purchase of R240.00 on Nov 20 (cost stays 1200c/loaf)
  const supplierId = findOrCreateSupplier(db, { name: 'Albany' });
  recordPurchase(db, {
    supplierId,
    invoiceNumber: 'ALB-1',
    date: '2026-11-20',
    items: [{ productId: breadId, qtyPacks: 20, packSize: 1, costPerPackCents: 1200 }],
    userId: owner,
    now: new Date('2026-11-20T08:00:00+02:00'),
  });

  // Cash sale of 2 loaves (R32) on Nov 20
  completeSale(db, {
    cart: addLine([], bread, 2),
    payments: [{ method: 'CASH', amount_cents: 3200 }],
    userId: owner,
    now: new Date('2026-11-20T10:00:00+02:00'),
  });

  // Credit sale of 3 loaves (R48) on Nov 22, and partial payment of R20 on Nov 23
  const custId = findOrCreateCustomer(db, { name: 'Thabo' });
  completeSale(db, {
    cart: addLine([], bread, 3),
    payments: [{ method: 'CREDIT', amount_cents: 4800, customer_name: 'Thabo' }],
    userId: owner,
    now: new Date('2026-11-22T11:00:00+02:00'),
  });
  recordPayment(db, { customerId: custId, amountCents: 2000, userId: owner, now: new Date('2026-11-23T12:00:00+02:00') });

  const report = periodReport(db, { fromDate: '2026-11-20', toDate: '2026-11-24' });

  assert.equal(report.salesTotalCents, 8000);
  assert.equal(report.saleCount, 2);
  // 5 loaves sold @ R16 = R80 revenue; cost = 5 * R12 = R60; profit = R20; margin = 25.0%
  assert.equal(report.marginRevenueCents, 8000);
  assert.equal(report.marginCostCents, 6000);
  assert.equal(report.grossProfitCents, 2000);
  assert.equal(report.grossMarginTenths, 250);
  assert.equal(report.creditIssuedCents, 4800);
  assert.equal(report.creditCollectedCents, 2000);
  assert.equal(report.supplierSpendCents, 24000);
  assert.equal(report.dailyTrend.length, 2);
  assert.equal(report.slowMovers[0].name, 'Dusty candles');
  assert.equal(report.slowMovers[0].sold_qty, 0);
  assert.equal(report.slowMovers[0].stock_level, 12);

  // Price history report
  changeProductPrice(db, breadId, 1750, owner);
  const prices = priceHistoryReport(db);
  assert.equal(prices.length, 1);
  assert.equal(prices[0].product_name, 'Brown bread');
  assert.equal(prices[0].old_price_cents, 1600);
  assert.equal(prices[0].new_price_cents, 1750);
  db.close();
});

test('period and price-change report screens render for managers and refuse cashiers', async () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Faizan', pin: '1998', role: 'owner' });
  createUser(db, { name: 'Suraya', pin: '3691', role: 'cashier' });
  const breadId = createProduct(db, { name: 'Bread', sell_by: 'EACH', vat_code: 'ZER', cost_cents: 1000, price_cents: 1500 });
  changeProductPrice(db, breadId, 1600, owner);

  const { base, stop } = await start(db);
  try {
    const ownerCookie = await signIn(base, 'Faizan', '1998');
    const cashierCookie = await signIn(base, 'Suraya', '3691');

    assert.equal((await get(base, '/report/period', cashierCookie)).status, 403);
    assert.equal((await get(base, '/report/prices', cashierCookie)).status, 403);

    const daily = await (await get(base, '/report', ownerCookie)).text();
    assert.match(daily, /href="\/report\/period/);
    assert.match(daily, /href="\/report\/prices"/);

    const period = await (await get(base, '/report/period?from=2026-11-01&to=2026-11-24', ownerCookie)).text();
    assert.match(period, /Gross profit|Gross margin/);
    assert.match(period, /Credit issued/);
    assert.match(period, /Supplier spend/);
    assert.doesNotMatch(period, /Cash today/, 'a period is not one day');
    assert.match(period, />Cash</);
    assert.match(period, />Card</);
    assert.match(period, />EFT</);
    assert.match(period, />Credit</);

    const priceLog = await (await get(base, '/report/prices', ownerCookie)).text();
    assert.match(priceLog, /Bread/);
    assert.match(priceLog, /R15\.00/);
    assert.match(priceLog, /R16\.00/);
  } finally {
    await stop();
  }
});
