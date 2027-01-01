import { cartTotal } from './cart.js';
import { isBalanced } from './payment.js';
import { findOrCreateCustomer, recordCharge, recordReversal, customerBalance, wouldExceedLimit } from './credit.js';
import { recordAudit } from './audit.js';
import { Refusal } from './refusal.js';
import { closedShiftAt } from './shifts.js';
import { t } from './strings.js';
// The next sale number, zero padded so the receipts sort and read the way a
// shopkeeper expects. Read inside the same transaction that writes the sale,
// so two sales cannot pick the same number.
function nextSaleNumber(db) {
  const highest = db.prepare('SELECT MAX(CAST(sale_number AS INTEGER)) AS n FROM sales').get().n;

  return String((highest ?? 0) + 1).padStart(4, '0');
}

// Turns a cart into a permanent record.
//
// Everything happens in one transaction. A power cut in the middle leaves
// either a whole sale or no sale — never a sale whose payments are missing, or
// stock that moved for goods nobody was charged for.
export function completeSale(db, { cart, payments, adjustments = [], userId, now = new Date() }) {
  const totalCents = cartTotal(cart);

  // Checked before anything is written, and enforced here in the database
  // layer rather than in a screen, so no other caller can get around it.
  if (!isBalanced(totalCents, payments, adjustments)) {
    throw new Error('A sale cannot be completed until payments and adjustments balance the total');
  }
  // A negative part can balance any total while taking cash out of the drawer.
  if (payments.some((payment) => !(payment.amount_cents > 0))) {
    throw new Error('Every payment must be more than nothing');
  }
  if (adjustments.some((adjustment) => adjustment.type !== 'ROUNDING' && !(adjustment.amount_cents > 0))) {
    throw new Error('A discount or giveaway must be more than nothing');
  }

  const write = db.transaction(() => {
    const saleNumber = nextSaleNumber(db);
    const saleId = db
      .prepare(
        `INSERT INTO sales (sale_number, user_id, datetime, total_cents, status,
                            invoice_name, invoice_address, invoice_vat_number)
         VALUES (?, ?, ?, ?, 'COMPLETE', ?, ?, ?)`
      )
      .run(saleNumber, userId, now.toISOString(), totalCents, null, null, null)
      .lastInsertRowid;

    const addItem = db.prepare(
      `INSERT INTO sale_items
         (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code,
          line_total_cents, original_unit_price_cents, price_overridden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const movementType =
      payments.length === 0 && adjustments.length > 0 && adjustments.every((a) => a.type === 'GIVEAWAY')
        ? 'GIVEAWAY'
        : 'SALE';
    const addMovement = db.prepare(
      `INSERT INTO stock_movements (product_id, type, qty_change, reference, datetime, user_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    for (const line of cart) {
      // The line already holds the name and price as they were when it was
      // rung up. Nothing is looked up again here, so editing a product
      // tomorrow cannot change what this sale says was sold.
      addItem.run(
        saleId,
        line.product_id,
        line.description,
        line.sell_by,
        line.qty,
        line.unit_price_cents,
        line.vat_code,
        line.line_total_cents,
        // Only set when the cashier repriced the line. The pair says both what
        // was charged and what would have been, so a report can tell a
        // deliberate override from an ordinary sale.
        line.original_unit_price_cents ?? null,
        line.price_overridden ?? 0
      );
      // Negative: goods leaving the shop. Units for EACH, grams for WEIGHT.
      //
      // An open-price line has no product, so there is nothing identifiable to
      // decrement. Inventing a movement would corrupt the one number the shop
      // trusts — stock is the sum of these rows.
      if (line.product_id != null) {
        addMovement.run(line.product_id, movementType, -line.qty, saleNumber, now.toISOString(), userId);
      }
    }

    const addPayment = db.prepare(
      'INSERT INTO payments (sale_id, method, amount_cents, customer_id) VALUES (?, ?, ?, ?)'
    );
    for (const payment of payments) {
      let customerId = null;

      if (payment.method === 'CREDIT') {
        // The customer is created here rather than when the button was
        // pressed, so a sale that is abandoned leaves no name in the book.
        // findOrCreateCustomer refuses an empty name.
        // A name that is new, or was taken off the book, opens at R0: the
        // limit is for a manager to give, not for the till to leave open.
        customerId = findOrCreateCustomer(db, {
          name: payment.customer_name,
          phone: payment.customer_phone,
          creditLimitCents: 0,
        });
      }

      addPayment.run(saleId, payment.method, payment.amount_cents, customerId);

      // The charge is written inside this same transaction as the sale it
      // belongs to. A charge with no sale behind it is money the customer can
      // rightly refuse to pay.
      if (customerId !== null) {
        // Checked here, against the balance as this transaction sees it, so a
        // second credit part or a charge made since Credit was pressed counts.
        // The manager who opened the account has already stood at the till for
        // this charge, so that one entry covers the R0 it starts with.
        if (payment.over_limit_by == null && payment.new_account_by == null && wouldExceedLimit(db, customerId, payment.amount_cents)) {
          throw new Refusal('OVER_LIMIT', 'A credit charge would pass the customer limit without a manager');
        }
        if (payment.over_limit_by != null) {
          const customer = db.prepare('SELECT name, credit_limit_cents FROM customers WHERE id = ?').get(customerId);
          recordAudit(db, {
            userId: payment.over_limit_by,
            action: 'CREDIT_OVER_LIMIT',
            entity: 'sale',
            entityId: saleId,
            after: {
              sale_number: saleNumber,
              name: customer.name,
              amount_cents: payment.amount_cents,
              balance_before_cents: customerBalance(db, customerId),
              limit_cents: customer.credit_limit_cents,
            },
            now,
          });
        }
        if (payment.new_account_by != null) {
          recordAudit(db, {
            userId: payment.new_account_by,
            action: 'CREDIT_NEW_ACCOUNT',
            entity: 'sale',
            entityId: saleId,
            after: {
              sale_number: saleNumber,
              name: payment.customer_name,
              amount_cents: payment.amount_cents,
              limit_cents: db.prepare('SELECT credit_limit_cents FROM customers WHERE id = ?').get(customerId).credit_limit_cents,
            },
            now,
          });
        }
        recordCharge(db, {
          customerId,
          amountCents: payment.amount_cents,
          saleId,
          userId,
          now,
        });
      }
    }

    const addAdjustment = db.prepare(
      'INSERT INTO adjustments (sale_id, type, amount_cents, reason, authorised_by) VALUES (?, ?, ?, ?, ?)'
    );
    for (const adjustment of adjustments) {
      addAdjustment.run(
        saleId,
        adjustment.type,
        adjustment.amount_cents,
        adjustment.reason ?? null,
        adjustment.authorised_by
      );
      if (adjustment.type === 'DISCOUNT' || adjustment.type === 'GIVEAWAY') {
        recordAudit(db, {
          userId: adjustment.authorised_by,
          action: adjustment.type,
          entity: 'sale',
          entityId: saleId,
          after: {
            sale_number: saleNumber,
            amount_cents: adjustment.amount_cents,
            reason: adjustment.reason ?? null,
          },
          now,
        });
      }
    }

    return saleId;
  });

  return write();
}

// A void is a new fact on top of the sale, never an edit of the original.
// Stock, credit and the audit line all follow the same UPDATE: if that
// UPDATE did not take the row, nothing else may be written either.
export function voidSale(db, { saleId, reason, userId, now = new Date() }) {
  const when = typeof now === 'string' ? now : now.toISOString();
  const sale = db.prepare('SELECT id, sale_number, datetime FROM sales WHERE id = ?').get(saleId);
  if (!sale) return false;

  return db.transaction(() => {
    // Goods already brought back were already paid out. A void on top would
    // pay them out again and put the same stock back twice.
    if (db.prepare('SELECT 1 FROM refunds WHERE sale_id = ?').get(sale.id)) return false;

    // A void would take the sale out of a count somebody already signed off,
    // while the cash that goes back to the customer leaves today's drawer.
    // A return does both honestly, in today's shift.
    const stillComplete = db.prepare("SELECT 1 FROM sales WHERE id = ? AND status = 'COMPLETE'").get(sale.id);
    if (stillComplete && closedShiftAt(db, sale.datetime)) {
      throw new Refusal('INVALID', t('sales.voidClosedShift'));
    }

    const updated = db
      .prepare(
        `UPDATE sales SET status = 'VOID', void_reason = ?, voided_by = ?, voided_at = ?
          WHERE id = ? AND status = 'COMPLETE'`
      )
      .run(reason, userId, when, sale.id);

    // Zero rows means another caller already took the sale. Stop before
    // stock, credit or the audit log grow a second time.
    if (updated.changes !== 1) return false;

    const addMovement = db.prepare(
      `INSERT INTO stock_movements (product_id, type, qty_change, reference, reason, datetime, user_id)
       VALUES (?, 'ADJUSTMENT', ?, ?, ?, ?, ?)`
    );
    for (const line of db
      .prepare('SELECT product_id, qty FROM sale_items WHERE sale_id = ?')
      .all(sale.id)) {
      if (line.product_id == null) continue;
      addMovement.run(
        line.product_id,
        line.qty,
        sale.sale_number,
        `Void of sale ${sale.sale_number}: ${reason}`,
        when,
        userId
      );
    }

    for (const credit of db
      .prepare(
        `SELECT customer_id, amount_cents FROM payments
          WHERE sale_id = ? AND method = 'CREDIT' AND customer_id IS NOT NULL`
      )
      .all(sale.id)) {
      recordReversal(db, {
        customerId: credit.customer_id,
        amountCents: credit.amount_cents,
        saleId: sale.id,
        userId,
      });
    }

    recordAudit(db, {
      userId,
      action: 'VOID',
      entity: 'sale',
      entityId: sale.id,
      before: { status: 'COMPLETE' },
      after: { sale_number: sale.sale_number, reason },
      now: when,
    });

    return true;
  })();
}
