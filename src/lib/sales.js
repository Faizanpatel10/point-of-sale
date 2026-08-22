import { cartTotal } from './cart.js';
import { isBalanced } from './payment.js';
import { findOrCreateCustomer, recordCharge } from './credit.js';
import { recordAudit } from './audit.js';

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

  const write = db.transaction(() => {
    const saleNumber = nextSaleNumber(db);
    const saleId = db
      .prepare(
        `INSERT INTO sales (sale_number, user_id, datetime, total_cents, status)
         VALUES (?, ?, ?, ?, 'COMPLETE')`
      )
      .run(saleNumber, userId, now.toISOString(), totalCents).lastInsertRowid;

    const addItem = db.prepare(
      `INSERT INTO sale_items
         (sale_id, product_id, description, sell_by, qty, unit_price_cents, vat_code,
          line_total_cents, original_unit_price_cents, price_overridden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const addMovement = db.prepare(
      `INSERT INTO stock_movements (product_id, type, qty_change, reference, datetime, user_id)
       VALUES (?, 'SALE', ?, ?, ?, ?)`
    );

    for (const line of cart) {
      // The line already holds the name, price and VAT code as they were when
      // it was rung up. Nothing is looked up again here, so editing a product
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
        addMovement.run(line.product_id, -line.qty, saleNumber, now.toISOString(), userId);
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
        customerId = findOrCreateCustomer(db, {
          name: payment.customer_name,
          phone: payment.customer_phone,
        });
      }

      addPayment.run(saleId, payment.method, payment.amount_cents, customerId);

      // The charge is written inside this same transaction as the sale it
      // belongs to. A charge with no sale behind it is money the customer can
      // rightly refuse to pay.
      if (customerId !== null) {
        recordCharge(db, {
          customerId,
          amountCents: payment.amount_cents,
          saleId,
          userId,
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
      if (adjustment.type === 'DISCOUNT') {
        recordAudit(db, {
          userId: adjustment.authorised_by,
          action: 'DISCOUNT',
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
