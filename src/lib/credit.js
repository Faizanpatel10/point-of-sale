import { recordAudit } from './audit.js';
import { shopDate, shopToday } from './when.js';
import { Refusal } from './refusal.js';

// The credit book.
//
// A balance is the sum of a customer's ledger, never a number anybody edits —
// the same rule as stock. balance_after_cents is written alongside so a
// statement reads like the paper page did, and a test holds the two to
// agreement.

// Digits with the spaces, dashes and leading plus people type, and enough
// digits to be callable. Loose on purpose: some customers have numbers from
// across the border.
export function isPhone(text) {
  const value = String(text ?? '');
  const digits = value.replace(/\D/g, '').length;
  return /^\+?[\d -]+$/.test(value) && digits >= 9 && digits <= 15;
}

function checkedPhone(phone) {
  if (phone !== null && !isPhone(phone)) throw new Refusal('BAD_PHONE', 'That is not a phone number');
  return phone;
}

export function findOrCreateCustomer(db, { name, phone = null, address = null, creditLimitCents }) {
  const trimmed = String(name ?? '').trim();
  // Credit written against nobody is money the shop can never collect.
  if (trimmed === '') throw new Refusal('NAME_NEEDED', 'A credit sale needs a customer name');

  const cleanPhone = checkedPhone(String(phone ?? '').trim() || null);
  const cleanAddress = String(address ?? '').trim() || null;
  // COLLATE NOCASE on the column, so this finds "thandi" for "Thandi".
  const existing = db.prepare('SELECT id, phone, address, active FROM customers WHERE name = ?').get(trimmed);

  if (existing) {
    // Taken off the book, then opened again: same page, but their old credit
    // limit does not come back on its own. Unless the caller says otherwise
    // they start at R0, never with no ceiling.
    if (existing.active === 0) {
      db.prepare('UPDATE customers SET active = 1, credit_limit_cents = ? WHERE id = ?').run(
        creditLimitCents === undefined ? 0 : creditLimitCents,
        existing.id
      );
    }
    // A number or address given later fills a blank, but a blank never wipes
    // one already written down.
    if (cleanPhone && !existing.phone) {
      db.prepare('UPDATE customers SET phone = ? WHERE id = ?').run(cleanPhone, existing.id);
    }
    if (cleanAddress && !existing.address) {
      db.prepare('UPDATE customers SET address = ? WHERE id = ?').run(cleanAddress, existing.id);
    }
    return existing.id;
  }

  return db
    .prepare(
      `INSERT INTO customers (name, phone, address, credit_limit_cents, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(trimmed, cleanPhone, cleanAddress, creditLimitCents ?? null, new Date().toISOString()).lastInsertRowid;
}

export function customerBalance(db, customerId) {
  return db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS balance FROM customer_ledger WHERE customer_id = ?')
    .get(customerId).balance;
}

// Every entry goes through here so the running balance is always computed from
// the same place, inside the same transaction as the row it describes.
function appendEntry(db, { customerId, type, amountCents, saleId, userId, now = new Date() }) {
  return db.transaction(() => {
    const balanceAfter = customerBalance(db, customerId) + amountCents;

    db.prepare(
      `INSERT INTO customer_ledger
         (customer_id, type, amount_cents, balance_after_cents, sale_id, datetime, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(customerId, type, amountCents, balanceAfter, saleId, now.toISOString(), userId);

    return balanceAfter;
  })();
}

// Goods taken now. Positive: it increases what is owed.
export function recordCharge(db, { customerId, amountCents, saleId = null, userId, now }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A credit charge must be a positive amount');
  }

  return appendEntry(db, { customerId, type: 'CHARGE', amountCents, saleId, userId, now });
}

// Money handed over against the account. Stored negative so the column sums to
// the balance without anything having to know what the types mean.
export function recordPayment(db, { customerId, amountCents, userId, now }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A credit payment must be a positive amount');
  }

  return appendEntry(db, { customerId, type: 'PAYMENT', amountCents: -amountCents, saleId: null, userId, now });
}

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (fromDate, toDate) => Math.round((Date.parse(toDate) - Date.parse(fromDate)) / DAY_MS);

// How old what they owe is. Money paid in clears the oldest goods first, the
// way a shopkeeper reads the paper page, so what is left is the newest.
export function creditAgeing(db, customerId, now = new Date()) {
  const rows = db
    .prepare('SELECT amount_cents, datetime FROM customer_ledger WHERE customer_id = ? ORDER BY datetime, id')
    .all(customerId);

  let paidIn = rows.filter((row) => row.amount_cents < 0).reduce((sum, row) => sum - row.amount_cents, 0);
  const today = shopToday(now);
  const ageing = { days0to7: 0, days8to30: 0, days31to60: 0, over60: 0 };

  for (const row of rows.filter((entry) => entry.amount_cents > 0)) {
    const cleared = Math.min(paidIn, row.amount_cents);
    paidIn -= cleared;
    const left = row.amount_cents - cleared;
    if (left === 0) continue;

    const days = daysBetween(shopDate(row.datetime), today);
    if (days <= 7) ageing.days0to7 += left;
    else if (days <= 30) ageing.days8to30 += left;
    else if (days <= 60) ageing.days31to60 += left;
    else ageing.over60 += left;
  }
  return ageing;
}

// A voided sale taken back off the account. Negative like a payment, so the
// column still sums to the balance, but typed apart from one: the customer
// handed over nothing, and a page that said they paid would be indefensible.
// The charge itself is left alone, so the page still shows what was taken.
export function recordReversal(db, { customerId, amountCents, saleId, userId }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A credit reversal must be a positive amount');
  }

  return appendEntry(db, { customerId, type: 'REVERSAL', amountCents: -amountCents, saleId, userId });
}

// Most owed first: the owner opens this to see who to chase.
export function listCustomers(db) {
  return db
    .prepare(
      `SELECT customers.id, customers.name, customers.phone, customers.address,
              customers.credit_limit_cents,
              COALESCE(SUM(customer_ledger.amount_cents), 0) AS balance_cents,
              MAX(customer_ledger.datetime) AS last_datetime
         FROM customers
         LEFT JOIN customer_ledger ON customer_ledger.customer_id = customers.id
        WHERE customers.active = 1
        GROUP BY customers.id
        ORDER BY balance_cents DESC, customers.name`
    )
    .all();
}

export function customerLedger(db, customerId, limit = 100) {
  return db
    .prepare(
      `SELECT customer_ledger.*, users.name AS recorded_by, sales.sale_number
         FROM customer_ledger
         LEFT JOIN users ON users.id = customer_ledger.user_id
         LEFT JOIN sales ON sales.id = customer_ledger.sale_id
        WHERE customer_id = ?
        ORDER BY customer_ledger.id DESC
        LIMIT ?`
    )
    .all(customerId, limit);
}

// Oldest first by the date on the line, so old paper entries typed in later
// sit where they happened. The running balance is added up in that order
// rather than read from balance_after_cents, which follows the typing order.
export function statementLines(db, customerId) {
  const rows = db
    .prepare(
      `SELECT customer_ledger.type, customer_ledger.amount_cents, customer_ledger.datetime,
              customer_ledger.sale_id, sales.sale_number
         FROM customer_ledger
         LEFT JOIN sales ON sales.id = customer_ledger.sale_id
        WHERE customer_id = ?
        ORDER BY customer_ledger.datetime, customer_ledger.id`
    )
    .all(customerId);
  let balance = 0;
  return rows.map((row) => {
    balance += row.amount_cents;
    return { ...row, balance_cents: balance };
  });
}

export function findCustomer(db, customerId) {
  return (
    db
      .prepare(
        'SELECT id, name, phone, address, credit_limit_cents FROM customers WHERE id = ? AND active = 1'
      )
      .get(customerId) ?? null
  );
}

export function findCustomerByName(db, name) {
  const trimmed = String(name ?? '').trim();
  if (trimmed === '') return null;
  return (
    db
      .prepare('SELECT id, name, phone, address, credit_limit_cents FROM customers WHERE name = ? AND active = 1')
      .get(trimmed) ?? null
  );
}

export function setCustomerDetails(db, customerId, { name, phone, address, creditLimitCents, userId }) {
  const before = db.prepare('SELECT name, phone, address, credit_limit_cents FROM customers WHERE id = ?').get(customerId);
  const nextName = name === undefined ? before.name : String(name).trim();
  if (nextName === '') throw new Refusal('NAME_NEEDED', 'A customer needs a name');
  if (name !== undefined) {
    const taken = db.prepare('SELECT id FROM customers WHERE name = ? AND id != ?').get(nextName, customerId);
    if (taken) throw new Refusal('NAME_TAKEN', 'That name is already in the book');
  }
  // Only a number being written is checked: one saved before this rule
  // existed must not stop the limit or the address being changed.
  if (phone !== before.phone) checkedPhone(phone);
  db.prepare(
    `UPDATE customers
        SET name = ?, phone = ?, address = ?, credit_limit_cents = ?
      WHERE id = ?`
  ).run(nextName, phone, address, creditLimitCents, customerId);

  if (userId != null && before.credit_limit_cents !== creditLimitCents) {
    recordAudit(db, {
      userId,
      action: 'CREDIT_LIMIT',
      entity: 'customer',
      entityId: customerId,
      before: { credit_limit_cents: before.credit_limit_cents },
      after: { name: before.name, credit_limit_cents: creditLimitCents },
    });
  }

  // Which fields changed, never their values: the audit log is read by every
  // manager, and a phone number or address in it is personal data (POPIA).
  const changed = [
    ['name', nextName, before.name],
    ['phone', phone, before.phone],
    ['address', address, before.address],
  ]
    .filter(([, next, previous]) => next !== previous)
    .map(([field]) => field);
  if (userId != null && changed.length > 0) {
    recordAudit(db, {
      userId,
      action: 'CUSTOMER_DETAILS',
      entity: 'customer',
      entityId: customerId,
      before: { name: before.name },
      after: { name: nextName, changed },
    });
  }
}

export function deactivateCustomer(db, customerId) {
  if (customerBalance(db, customerId) !== 0) {
    throw new Refusal('STILL_OWES', 'A customer who still owes cannot be removed');
  }
  // The ledger keeps the name for the history. How to reach them is personal
  // information the shop has no reason left to hold (POPIA), and removing them
  // ends any credit limit they used to have.
  db.prepare(
    'UPDATE customers SET active = 0, phone = NULL, address = NULL, credit_limit_cents = 0 WHERE id = ?'
  ).run(customerId);
}

// Null limit means no cap. A set limit is in cents, same as every other money
// figure. The till asks this before writing a charge so the book cannot run
// past what the owner agreed.
export function wouldExceedLimit(db, customerId, extraCents) {
  const row = db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(customerId);
  if (row?.credit_limit_cents == null) return false;
  return customerBalance(db, customerId) + extraCents > row.credit_limit_cents;
}
