import { test, expect, openTill, scan } from './fixtures/pos.js';
import { closeShift } from '../src/lib/shifts.js';
import { stockLevel } from '../src/lib/stock.js';

async function reopenTill(page, pos) {
  await page.goto(`${pos.baseURL}/shift/open`);
  await page.getByRole('textbox', { name: 'Cash in the drawer' }).fill('0.00');
  await page.getByRole('button', { name: 'Open till' }).click();
  await expect(page).toHaveURL(/\/till$/);
}

test.describe('owner decisions', () => {
  test('a sale from a cashed-up shift cannot be voided, and is returned in today\'s shift instead', async ({ page, pos }) => {
    await openTill(page, pos);
    await scan(page, pos.products.itemA.barcode);
    await page.getByRole('button', { name: 'Exact' }).click();
    await page.getByRole('button', { name: 'Cash' }).click();
    await expect(page.getByText('Sale complete')).toBeVisible();

    closeShift(pos.db, { countedCashCents: 1000, countedCardCents: 0, userId: pos.accounts.owner.id });
    const closed = pos.db.prepare('SELECT id, expected_cash_cents, counted_cash_cents, variance_cents FROM shifts').get();
    await reopenTill(page, pos);

    // A void from a browser form, as the till's own button would send it.
    await page.evaluate(
      ({ name, pin }) => {
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '/sales/1/void';
        for (const [field, value] of Object.entries({ reason: 'Fictional mistake', manager_name: name, manager_pin: pin })) {
          const input = document.createElement('input');
          input.name = field;
          input.value = value;
          form.append(input);
        }
        document.body.append(form);
        form.submit();
      },
      { name: pos.accounts.manager.name, pin: pos.accounts.manager.pin }
    );
    await expect(page.getByRole('alert')).toContainText('already been cashed up');
    expect(pos.db.prepare('SELECT status FROM sales').get().status).toBe('COMPLETE');

    await page.goto(`${pos.baseURL}/sales/1/return`);
    await page.getByRole('row', { name: /Playwright Item A/ }).getByRole('textbox').fill('1');
    await page.getByRole('textbox', { name: 'Reason' }).fill('Fictional return');
    await page.getByRole('textbox', { name: 'Manager name' }).fill(pos.accounts.manager.name);
    await page.getByRole('textbox', { name: 'Manager PIN' }).fill(pos.accounts.manager.pin);
    await page.getByRole('button', { name: 'Return' }).click();
    await expect(page.getByText(/Returned .* R10\.00 Cash from the drawer/)).toBeVisible();

    // The old cash-up is as it was counted; the refund sits in the new shift.
    expect(pos.db.prepare('SELECT id, expected_cash_cents, counted_cash_cents, variance_cents FROM shifts WHERE id = ?').get(closed.id)).toEqual(closed);
    expect(pos.db.prepare('SELECT amount_cents, method FROM refunds').get()).toEqual({ amount_cents: 1000, method: 'CASH' });
    expect(stockLevel(pos.db, pos.products.itemA.id)).toBe(20);

    await page.goto(`${pos.baseURL}/audit`);
    await expect(page.getByText(/Return of a cashed-up sale/)).toBeVisible();
    await page.getByRole('link', { name: 'Open cash-up' }).first().click();
    await expect(page).toHaveURL(new RegExp(`/shift/${closed.id}$`));
  });

  test('capturing the same supplier invoice twice is refused and shows the first one', async ({ page, pos }) => {
    await page.goto(`${pos.baseURL}/login`);
    await page.getByRole('textbox', { name: 'Name' }).fill(pos.accounts.manager.name);
    await page.getByRole('textbox', { name: 'PIN' }).fill(pos.accounts.manager.pin);
    await page.getByRole('button', { name: 'Sign in' }).click();

    const capture = async (invoice) => {
      await page.goto(`${pos.baseURL}/purchases/new`);
      await page.locator('[name="supplier_name"]').fill('Fictional Wholesaler');
      await page.locator('[name="invoice_number"]').fill(invoice);
      await page.locator('[name="product_id_0"]').selectOption(String(pos.products.itemA.id));
      await page.locator('[name="qty_packs_0"]').fill('2');
      await page.locator('[name="cost_per_pack_0"]').fill('6.00');
      await page.getByRole('button', { name: 'Save invoice' }).click();
    };

    await capture('INV 1001');
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM purchases').get().n).toBe(1);
    const stock = () => stockLevel(pos.db, pos.products.itemA.id);
    const before = stock();

    await capture('inv1001 ');
    await expect(page.getByRole('alert')).toContainText('already captured');
    await expect(page.getByRole('alert')).toContainText('Fictional Wholesaler');
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM purchases').get().n).toBe(1);
    expect(stock()).toBe(before);
  });

  test('a new name charged to credit at the till starts at R0 and needs a manager', async ({ page, pos }) => {
    await openTill(page, pos, pos.accounts.cashier);
    await scan(page, pos.products.itemA.barcode);
    await page.getByRole('button', { name: 'Credit' }).click();
    await page.locator('#customer-name').fill('Fictional Newcomer');
    await page.locator('#record-credit').click();
    await expect(page.getByRole('alert')).toBeVisible();
    expect(pos.db.prepare('SELECT COUNT(*) AS n FROM customers').get().n).toBe(0);

    await page.locator('#limit-manager').fill(pos.accounts.manager.name);
    await page.locator('#limit-pin').fill(pos.accounts.manager.pin);
    await page.locator('#record-credit').click();
    await expect(page.getByText('Sale complete')).toBeVisible();

    expect(pos.db.prepare('SELECT name, credit_limit_cents FROM customers').get()).toEqual({
      name: 'Fictional Newcomer',
      credit_limit_cents: 0,
    });
    expect(pos.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'CREDIT_NEW_ACCOUNT'").get().n).toBe(1);
  });
});
