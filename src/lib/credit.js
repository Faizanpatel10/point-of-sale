// The credit book.
//
// A balance is the sum of a customer's ledger, never a number anybody edits —
// the same rule as stock. balance_after_cents is written alongside so a
// statement reads like the paper page did, and a test holds the two to
// agreement.

export function findOrCreateCustomer(db, { name, phone = null }) {
  const trimmed = String(name ?? '').trim();
  // Credit written against nobody is money the shop can never collect.
  if (trimmed === '') throw new Error('A credit sale needs a customer name');

  const cleanPhone = String(phone ?? '').trim() || null;
  // COLLATE NOCASE on the column, so this finds "thandi" for "Thandi".
  const existing = db.prepare('SELECT id, phone FROM customers WHERE name = ?').get(trimmed);

  if (existing) {
    // A number given later fills a blank, but a blank never wipes one already
    // written down.
    if (cleanPhone && !existing.phone) {
      db.prepare('UPDATE customers SET phone = ? WHERE id = ?').run(cleanPhone, existing.id);
    }
    return existing.id;
  }

  return db
    .prepare('INSERT INTO customers (name, phone, created_at) VALUES (?, ?, ?)')
    .run(trimmed, cleanPhone, new Date().toISOString()).lastInsertRowid;
}

export function customerBalance(db, customerId) {
  return db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS balance FROM customer_ledger WHERE customer_id = ?')
    .get(customerId).balance;
}

// Both entries go through here so the running balance is always computed from
// the same place, inside the same transaction as the row it describes.
function appendEntry(db, { customerId, type, amountCents, saleId, userId }) {
  return db.transaction(() => {
    const balanceAfter = customerBalance(db, customerId) + amountCents;

    db.prepare(
      `INSERT INTO customer_ledger
         (customer_id, type, amount_cents, balance_after_cents, sale_id, datetime, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(customerId, type, amountCents, balanceAfter, saleId, new Date().toISOString(), userId);

    return balanceAfter;
  })();
}

// Goods taken now. Positive: it increases what is owed.
export function recordCharge(db, { customerId, amountCents, saleId = null, userId }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A credit charge must be a positive amount');
  }

  return appendEntry(db, { customerId, type: 'CHARGE', amountCents, saleId, userId });
}

// Money handed over against the account. Stored negative so the column sums to
// the balance without anything having to know what the types mean.
export function recordPayment(db, { customerId, amountCents, userId }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('A credit payment must be a positive amount');
  }

  return appendEntry(db, { customerId, type: 'PAYMENT', amountCents: -amountCents, saleId: null, userId });
}

// Most owed first: the owner opens this to see who to chase.
export function listCustomers(db) {
  return db
    .prepare(
      `SELECT customers.id, customers.name, customers.phone,
              COALESCE(SUM(customer_ledger.amount_cents), 0) AS balance_cents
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

export function findCustomer(db, customerId) {
  return db.prepare('SELECT id, name, phone FROM customers WHERE id = ?').get(customerId) ?? null;
}
