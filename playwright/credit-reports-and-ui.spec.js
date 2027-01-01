import { test, expect, login, openTill, scan } from './fixtures/pos.js';

test.describe('credit, reports, responsive layout, and accessibility', () => {
  test('credit customer persists and payment above the balance is refused', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.manager);
    await page.goto(`${pos.baseURL}/credit/new`);
    await page.getByRole('textbox', { name: 'Customer' }).fill('Fictional Credit Customer');
    await page.getByRole('textbox', { name: 'Credit limit' }).fill('50.00');
    await page.getByRole('button', { name: 'Add customer' }).click();

    await expect(page.getByRole('heading', { name: 'Fictional Credit Customer' })).toBeVisible();
    await expect(page.getByText('Owes R0.00')).toBeVisible();

    await page.getByRole('textbox', { name: 'They paid' }).fill('1.00');
    await page.getByRole('button', { name: 'Take payment' }).click();
    await expect(page.getByRole('alert')).toHaveText('That is more than they owe.');
    await expect(page.getByText('Owes R0.00')).toBeVisible();

    const customer = pos.db
      .prepare("SELECT name, credit_limit_cents FROM customers WHERE name = 'Fictional Credit Customer'")
      .get();
    expect(customer).toEqual({
      name: 'Fictional Credit Customer',
      credit_limit_cents: 5000,
    });
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM customer_ledger').get().n).toBe(0);
  });

  test('daily report agrees with a known completed sale', async ({ page, pos }) => {
    await openTill(page, pos, pos.accounts.manager);
    await scan(page, pos.products.itemA.barcode);
    await scan(page, pos.products.itemB.barcode);
    await page.getByRole('button', { name: 'Exact' }).click();
    await page.getByRole('button', { name: 'Cash' }).click();

    await page.goto(`${pos.baseURL}/report`);
    await expect(page.getByText('Takings R15.00')).toBeVisible();
    await expect(page.getByText('Sales 1')).toBeVisible();
    await expect(page.getByRole('row', { name: /Cash today.*R15\.00/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Playwright Item A.*R10\.00/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Playwright Item B.*R5\.00/ })).toBeVisible();
  });

  test('till controls stay on screen at supported and stress-test widths', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.cashier);

    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.reload();

      await expect(page.getByRole('textbox', { name: 'Add item to sale' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cash' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Card' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Credit' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'More' })).toBeVisible();

      const dimensions = await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      expect(dimensions.scrollWidth).toBe(dimensions.clientWidth);
    }
  });

  test('primary till flow has labels, initial focus, visible focus, and keyboard navigation', async ({
    page,
    pos,
  }) => {
    await login(page, pos, pos.accounts.cashier);
    const entry = page.getByRole('textbox', { name: 'Add item to sale' });
    await expect(entry).toBeFocused();

    const outline = await entry.evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: style.outlineWidth };
    });
    expect(outline.style).not.toBe('none');
    expect(Number.parseFloat(outline.width)).toBeGreaterThanOrEqual(2);

    await page.keyboard.press('Tab');
    await expect(page.getByRole('textbox', { name: 'They gave' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Clear' })).toBeFocused();
  });
});
