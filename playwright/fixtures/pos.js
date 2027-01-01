import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect } from '@playwright/test';
import { openDatabase } from '../../src/lib/db.js';
import { migrate } from '../../src/lib/migrate.js';
import { createProduct, addBarcode } from '../../src/lib/products.js';
import { receiveStock } from '../../src/lib/stock.js';
import { createUser } from '../../src/lib/users.js';
import { createApp } from '../../src/server.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations');

function createTestUser(db, name, role) {
  for (;;) {
    const pin = String(randomInt(100000, 1000000));
    try {
      const id = createUser(db, { name, pin, role });
      return { id, name, pin, role };
    } catch (error) {
      if (!String(error.message).includes('easy to guess')) throw error;
    }
  }
}

function createStockedProduct(db, ownerId, fields, barcode, qty) {
  const id = createProduct(db, {
    name_gu: '',
    name_hi: '',
    category_id: null,
    sell_by: 'EACH',
    vat_code: 'ZER',
    cost_cents: 0,
    pack_size: 1,
    parent_product_id: null,
    units_per_parent: null,
    tile_order: null,
    active: 1,
    ...fields,
  });
  addBarcode(db, id, barcode);
  receiveStock(db, { productId: id, qty, reason: 'Playwright test stock', userId: ownerId });
  return { id, barcode, ...fields };
}

export const test = base.extend({
  pos: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), 'spaza-pos-playwright-'));
    const db = openDatabase(':memory:');
    migrate(db, MIGRATIONS);

    const accounts = {
      owner: createTestUser(db, 'Playwright Owner', 'owner'),
      manager: createTestUser(db, 'Playwright Manager', 'manager'),
      cashier: createTestUser(db, 'Playwright Cashier', 'cashier'),
    };
    const products = {
      itemA: createStockedProduct(
        db,
        accounts.owner.id,
        { name: 'Playwright Item A', price_cents: 1000 },
        '990000000001',
        20
      ),
      itemB: createStockedProduct(
        db,
        accounts.owner.id,
        { name: 'Playwright Item B', price_cents: 500 },
        '990000000002',
        20
      ),
    };

    const server = createApp(db, {
      backupDir: join(root, 'backups'),
      dataDir: root,
      envPath: join(root, '.env'),
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    const baseURL = `http://127.0.0.1:${address.port}`;

    try {
      await use({ accounts, baseURL, db, products });
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
});

export async function login(page, pos, account = pos.accounts.owner) {
  await page.goto(`${pos.baseURL}/login`);
  await page.getByRole('textbox', { name: 'Name' }).fill(account.name);
  await page.getByRole('textbox', { name: 'PIN' }).fill(account.pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/till$/);
}

export async function openTill(page, pos, account = pos.accounts.owner) {
  await login(page, pos, account);
  await page.goto(`${pos.baseURL}/shift/open`);
  await page.getByRole('textbox', { name: 'Cash in the drawer' }).fill('0.00');
  await page.getByRole('button', { name: 'Open till' }).click();
  await expect(page).toHaveURL(/\/till$/);
}

export async function scan(page, barcode) {
  const entry = page.getByRole('textbox', { name: 'Add item to sale' });
  await entry.fill(barcode);
  await entry.press('Enter');
}

export { expect };
