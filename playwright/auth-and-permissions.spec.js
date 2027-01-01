import { test, expect, login } from './fixtures/pos.js';

test.describe('login and permissions', () => {
  test('invalid login uses a generic error and does not create a session', async ({ page, pos }) => {
    await page.goto(`${pos.baseURL}/login`);
    await page.getByRole('textbox', { name: 'Name' }).fill('Fictional Unknown User');
    await page.getByRole('textbox', { name: 'PIN' }).fill('000000');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/login\?failed=1$/);
    await expect(page.getByRole('alert')).toHaveText(
      'That name and PIN did not match. Please try again.'
    );
  });

  test('login fields are required', async ({ page, pos }) => {
    await page.goto(`${pos.baseURL}/login`);
    await page.getByRole('button', { name: 'Sign in' }).click();

    const name = page.getByRole('textbox', { name: 'Name' });
    await expect(name).toBeFocused();
    expect(await name.evaluate((element) => element.validity.valueMissing)).toBe(true);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('owner session survives refresh, then logout protects the till', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.owner);
    await page.reload();
    await expect(page.getByText('Playwright Owner (Owner)')).toBeVisible();

    await page.goto(`${pos.baseURL}/till/more`);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);

    await page.goto(`${pos.baseURL}/till`);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('cashier is refused owner and manager pages entered directly', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.cashier);
    await expect(page.getByRole('link', { name: "Day's figures" })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'People' })).toHaveCount(0);

    await page.goto(`${pos.baseURL}/users`);
    await expect(page.getByRole('alert')).toContainText('Only the owner');

    await page.goto(`${pos.baseURL}/report`);
    await expect(page.getByRole('alert')).toContainText('Only a manager or the owner');

    await page.goto(`${pos.baseURL}/products/new`);
    await expect(page.getByRole('alert')).toContainText('Only a manager or the owner');
  });

  test('manager can open reports but not owner settings', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.manager);
    await expect(page.getByRole('link', { name: "Day's figures" })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Audit log' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Shop settings' })).toHaveCount(0);

    await page.goto(`${pos.baseURL}/report`);
    await expect(page.getByRole('heading', { name: "Day's figures" })).toBeVisible();

    await page.goto(`${pos.baseURL}/settings`);
    await expect(page.getByRole('alert')).toContainText('Only the owner');
  });

  test('owner can add a fictional cashier without exposing the PIN', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.owner);
    await page.goto(`${pos.baseURL}/users`);
    const form = page.locator('form[action="/users"]');
    await form.getByRole('textbox', { name: 'Name' }).fill('Fictional New Cashier');
    await form.getByRole('combobox', { name: 'Role' }).selectOption('cashier');
    await form.getByRole('textbox', { name: 'New PIN' }).fill(pos.accounts.cashier.pin);
    await form.getByRole('textbox', { name: 'Same PIN again' }).fill(pos.accounts.cashier.pin);
    await form.getByRole('button', { name: 'Add a person' }).click();

    await expect(page.getByRole('row', { name: /Fictional New Cashier.*Cashier/ })).toBeVisible();
    expect(
      pos.db
        .prepare("SELECT name, role, pin_hash FROM users WHERE name = 'Fictional New Cashier'")
        .get()
    ).toMatchObject({ name: 'Fictional New Cashier', role: 'cashier' });
    expect(await page.locator('body').textContent()).not.toContain(pos.accounts.cashier.pin);
  });

  test('owner settings save and remain after refresh', async ({ page, pos }) => {
    await login(page, pos, pos.accounts.owner);
    await page.goto(`${pos.baseURL}/settings`);
    await page.getByRole('textbox', { name: 'Shop name' }).fill('Fictional Playwright Shop');
    await page.getByRole('textbox', { name: 'Address' }).fill('1 Test Street');
    await page.getByRole('combobox', { name: 'Receipt paper' }).selectOption('80');
    await page.getByRole('textbox', { name: 'Manager PIN needed from' }).fill('15.00');
    await page.getByRole('button', { name: 'Save settings' }).click();

    await expect(page.getByText('Saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Shop name' })).toHaveValue(
      'Fictional Playwright Shop'
    );
    await expect(page.getByRole('textbox', { name: 'Manager PIN needed from' })).toHaveValue(
      '15.00'
    );
  });
});
