import { once } from 'node:events';
import http from 'node:http';
import { test, expect, login } from './fixtures/pos.js';
import { findOrCreateCustomer, recordCharge } from '../src/lib/credit.js';

// A second tap on a slow screen used to post the same form twice, and the
// server saved both: a customer's payment taken twice, stock received twice.
// The shop PC answers in a few milliseconds when its disk is quick and much
// longer when it is not, so the answer is held back here to make the second
// tap land while the first is still on its way. Only the answer is delayed:
// every request reaches the real server straight away.
async function slowFront(realBaseURL, delayMs) {
  const real = new URL(realBaseURL);
  const server = http.createServer((request, response) => {
    const upstream = http.request(
      { host: real.hostname, port: real.port, path: request.url, method: request.method, headers: request.headers },
      (answer) => {
        setTimeout(() => {
          response.writeHead(answer.statusCode, answer.headers);
          answer.pipe(response);
        }, delayMs);
      }
    );
    request.pipe(upstream);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, baseURL: `http://127.0.0.1:${server.address().port}` };
}

// Two taps 100ms apart at the same spot, the way a hurried hand does it.
// Locator.click() would wait for the page to settle between them.
async function tapTwice(page, locator) {
  const box = await locator.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(100);
  await page.mouse.click(x, y);
}

test.describe('a form tapped twice is saved once', () => {
  test('a credit payment tapped twice is taken once', async ({ page, pos }) => {
    const customerId = findOrCreateCustomer(pos.db, { name: 'Fictional Double Tap' });
    recordCharge(pos.db, { customerId, amountCents: 10000, userId: pos.accounts.owner.id });
    const front = await slowFront(pos.baseURL, 500);

    try {
      await login(page, { ...pos, baseURL: front.baseURL }, pos.accounts.owner);
      await page.goto(`${front.baseURL}/credit/${customerId}`);

      await page.locator('#amount').fill('10.00');
      const button = page.getByRole('button', { name: 'Take payment' });
      await tapTwice(page, button);
      await page.waitForTimeout(1500);

      expect(
        pos.db.prepare("SELECT COUNT(*) AS n FROM customer_ledger WHERE customer_id = ? AND type = 'PAYMENT'").get(customerId).n
      ).toBe(1);
    } finally {
      front.server.close();
    }
  });

  test('stock received tapped twice is received once', async ({ page, pos }) => {
    const front = await slowFront(pos.baseURL, 500);

    try {
      await login(page, { ...pos, baseURL: front.baseURL }, pos.accounts.owner);
      await page.goto(`${front.baseURL}/stock/${pos.products.itemA.id}`);

      const form = page.locator('form', { has: page.locator('button[value="receive"]') });
      await form.locator('input[name="qty"]').fill('5');
      await tapTwice(page, form.getByRole('button'));
      await page.waitForTimeout(1500);

      const level = pos.db
        .prepare('SELECT SUM(qty_change) AS n FROM stock_movements WHERE product_id = ?')
        .get(pos.products.itemA.id).n;
      expect(level).toBe(25);
    } finally {
      front.server.close();
    }
  });
});
