import { test, expect, openTill, scan } from './fixtures/pos.js';

test.describe('sales, payments, receipts, and returns', () => {
  test('multi-item split payment records the expected sale, receipt, and stock', async ({
    page,
    pos,
  }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemB.barcode);

    await expect(page.getByText('R25.00', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('3 items')).toBeVisible();

    await page.getByRole('textbox', { name: 'They gave' }).fill('20.00');
    await page.getByRole('button', { name: 'Cash' }).click();
    await expect(page.getByText('Still to pay R5.00')).toBeVisible();

    await page.getByRole('button', { name: 'Card' }).click();
    await expect(page.getByText('Did the card go through?')).toBeVisible();
    await page.getByRole('button', { name: 'Yes' }).click();

    await expect(page.getByText('Sale complete')).toBeVisible();
    await expect(page.getByText('Sale number 0001')).toBeVisible();
    await expect(page.getByText('R0.00', { exact: true }).last()).toBeVisible();

    const sale = pos.db.prepare('SELECT id, total_cents, status FROM sales').get();
    expect(sale).toMatchObject({ total_cents: 2500, status: 'COMPLETE' });
    expect(
      pos.db
        .prepare('SELECT method, amount_cents FROM payments ORDER BY id')
        .all()
    ).toEqual([
      { method: 'CASH', amount_cents: 2000 },
      { method: 'CARD', amount_cents: 500 },
    ]);

    await page.goto(`${pos.baseURL}/sales`);
    await expect(page.getByRole('row', { name: /0001.*R25\.00.*Complete/ })).toBeVisible();
    await page.getByRole('link', { name: 'Receipt' }).click();
    const receipt = page.locator('.receipt');
    await expect(receipt).toContainText('Playwright Item A');
    await expect(receipt).toContainText('2 @ R10.00');
    await expect(receipt).toContainText('R20.00');
    await expect(receipt).toContainText('Cash');
    await expect(receipt).toContainText('Card');
    await expect(receipt).toContainText('R5.00');
    await expect(page.getByText(/VAT|Tax Invoice/)).toHaveCount(0);

    expect(stockFor(pos, pos.products.itemA.id)).toBe(18);
    expect(stockFor(pos, pos.products.itemB.id)).toBe(19);
  });

  test('cash overpayment shows correct change and rapid submission creates one sale', async ({
    page,
    pos,
  }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await page.getByRole('textbox', { name: 'They gave' }).fill('20.00');
    await page.getByRole('button', { name: 'Cash' }).click({ clickCount: 2 });

    await expect(page.getByText('Sale complete')).toBeVisible();
    await expect(page.getByLabel('Change')).toHaveText('R10.00');
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM sales').get().n).toBe(1);
    expect(stockFor(pos, pos.products.itemA.id)).toBe(19);
  });

  test('removing and clearing an unfinished sale records no sale or stock movement', async ({
    page,
    pos,
  }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Nothing in the cart yet.')).toBeVisible();

    await scan(page, pos.products.itemB.barcode);
    await page.getByRole('link', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Void sale', exact: true }).click();

    await expect(page.getByText('Nothing in the cart yet.')).toBeVisible();
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM sales').get().n).toBe(0);
    expect(stockFor(pos, pos.products.itemA.id)).toBe(20);
    expect(stockFor(pos, pos.products.itemB.id)).toBe(20);
  });

  test('card refund cannot exceed the card share of a split payment', async ({ page, pos }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemB.barcode);
    await page.getByRole('textbox', { name: 'They gave' }).fill('20.00');
    await page.getByRole('button', { name: 'Cash' }).click();
    await page.getByRole('button', { name: 'Card' }).click();
    await page.getByRole('button', { name: 'Yes' }).click();

    await page.goto(`${pos.baseURL}/sales/1/return`);
    const itemARow = page.getByRole('row', { name: /Playwright Item A/ });
    await itemARow.getByRole('textbox').fill('1');
    await page.getByRole('radio', { name: 'Back on the card machine' }).check();
    await page.getByRole('textbox', { name: 'Reason' }).fill('Fictional return');
    await page.getByRole('textbox', { name: 'Manager name' }).fill(pos.accounts.manager.name);
    await page.getByRole('textbox', { name: 'Manager PIN' }).fill(pos.accounts.manager.pin);
    await page.getByRole('button', { name: 'Return' }).click();

    await expect(page.getByRole('alert')).toContainText('more than was paid by card');
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM refunds').get().n).toBe(0);
    expect(stockFor(pos, pos.products.itemA.id)).toBe(18);
  });

  test('partial cash return restores only the returned quantity', async ({ page, pos }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemB.barcode);
    await page.getByRole('button', { name: 'Exact' }).click();
    await page.getByRole('button', { name: 'Cash' }).click();

    await page.goto(`${pos.baseURL}/sales/1/return`);
    await page.getByRole('row', { name: /Playwright Item A/ }).getByRole('textbox').fill('1');
    await page.getByRole('textbox', { name: 'Reason' }).fill('Fictional return');
    await page.getByRole('textbox', { name: 'Manager name' }).fill(pos.accounts.manager.name);
    await page.getByRole('textbox', { name: 'Manager PIN' }).fill(pos.accounts.manager.pin);
    await page.getByRole('button', { name: 'Return' }).click();

    await expect(page.getByText(/Returned .* R10\.00 Cash from the drawer/)).toBeVisible();
    expect(stockFor(pos, pos.products.itemA.id)).toBe(19);
    expect(stockFor(pos, pos.products.itemB.id)).toBe(19);
    expect(pos.db.prepare('SELECT amount_cents, method FROM refunds').get()).toEqual({
      amount_cents: 1000,
      method: 'CASH',
    });
  });
});

function stockFor(pos, productId) {
  return pos.db
    .prepare(
      'SELECT COALESCE(SUM(qty_change), 0) AS n FROM stock_movements WHERE product_id = ?'
    )
    .get(productId).n;
}
