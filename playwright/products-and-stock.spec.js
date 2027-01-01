import { test, expect, login } from './fixtures/pos.js';

test.describe('products and stock', () => {
  test('manager can search, add, edit, deactivate, and find a deactivated product', async ({
    page,
    pos,
  }) => {
    await login(page, pos, pos.accounts.manager);
    await page.goto(`${pos.baseURL}/products`);

    await page.getByRole('searchbox', { name: 'Search' }).fill('Item A');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('row', { name: /Playwright Item A/ })).toBeVisible();

    await page.getByRole('link', { name: 'New product' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Fictional New Product');
    await page.getByRole('textbox', { name: 'Price' }).fill('12.34');
    await page.getByRole('textbox', { name: 'Barcode' }).fill('990000000099');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Fictional New Product')).toBeVisible();

    const row = page.getByRole('row', { name: /Fictional New Product/ });
    await row.getByRole('link', { name: 'Edit' }).click();
    await page.getByRole('textbox', { name: 'Price' }).fill('13.00');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row', { name: /Fictional New Product.*R13\.00/ })).toBeVisible();

    await page
      .getByRole('row', { name: /Fictional New Product/ })
      .getByRole('button', { name: 'Deactivate' })
      .click();
    await expect(page.getByText('Fictional New Product')).toHaveCount(0);

    await page.getByRole('checkbox', { name: 'Show deactivated' }).check();
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('row', { name: /Fictional New Product.*Deactivated/ })).toBeVisible();
  });

  test('duplicate barcode is refused and does not create another product', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.manager);
    await page.goto(`${pos.baseURL}/products/new`);
    await page.getByRole('textbox', { name: 'Name' }).fill('Fictional Duplicate');
    await page.getByRole('textbox', { name: 'Price' }).fill('2.00');
    await page.getByRole('textbox', { name: 'Barcode' }).fill(pos.products.itemA.barcode);
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByRole('alert')).toHaveText(
      'That barcode already belongs to another product.'
    );
    expect(
      pos.db.prepare("SELECT COUNT(*) AS n FROM products WHERE name = 'Fictional Duplicate'").get().n
    ).toBe(0);
  });

  test('required product fields and fractional each-item stock are rejected', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.manager);
    await page.goto(`${pos.baseURL}/products/new`);
    await page.getByRole('button', { name: 'Save' }).click();
    const name = page.getByRole('textbox', { name: 'Name' });
    expect(await name.evaluate((element) => element.validity.valueMissing)).toBe(true);

    await page.goto(`${pos.baseURL}/stock/${pos.products.itemA.id}`);
    const receive = page.getByRole('heading', { name: 'Receive delivery' }).locator('..');
    await receive.getByRole('textbox', { name: 'Quantity' }).fill('1.5');
    await receive.getByRole('button', { name: 'Receive delivery' }).click();
    await expect(page.getByRole('alert')).toHaveText('That quantity could not be read.');

    const refreshedReceive = page.getByRole('heading', { name: 'Receive delivery' }).locator('..');
    await refreshedReceive.getByRole('textbox', { name: 'Quantity' }).fill('5');
    await refreshedReceive.getByRole('textbox', { name: 'Note' }).fill('Fictional delivery');
    await refreshedReceive.getByRole('button', { name: 'Receive delivery' }).click();
    await expect(page.getByText('On hand 25')).toBeVisible();

    expect(
      pos.db
        .prepare(
          'SELECT COALESCE(SUM(qty_change), 0) AS n FROM stock_movements WHERE product_id = ?'
        )
        .get(pos.products.itemA.id).n
    ).toBe(25);
  });
});
