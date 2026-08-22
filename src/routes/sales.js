import express from 'express';
import { receiptData, receiptText, receiptEscPos } from '../lib/receipt.js';
import { formatRands } from '../lib/money.js';
import { parseWeight } from '../lib/weight.js';
import { verifyManager } from '../lib/users.js';
import { recordReversal } from '../lib/credit.js';
import { recordAudit } from '../lib/audit.js';
import { returnSale, returnedQty } from '../lib/returns.js';
import { formatStockQty } from '../lib/stock.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

// Change is passed in the address only for the freshly completed sale, and
// only digits are accepted: a reprint has no change to show, and a crafted
// value cannot become arithmetic — it is display only.
const changeFrom = (request) => {
  const raw = String(request.query.change ?? '');
  return /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : null;
};

export function salesRoutes(db) {
  const router = express.Router();

  // Past sales and receipts are the shop's money history. Same rule as the
  // credit book: a session, or the login screen.
  router.use((request, response, next) => {
    if (!userFromRequest(db, request)) return response.redirect('/login');
    return next();
  });

  router.get('/', (request, response) => {
    const sales = db
      .prepare(
        `SELECT id, sale_number, datetime, total_cents, status
           FROM sales ORDER BY id DESC LIMIT 50`
      )
      .all();
    response.render('sales/list', { sales, formatRands, t });
  });

  const linesForReturn = (saleId) =>
    db
      .prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id')
      .all(saleId)
      .map((line) => ({
        ...line,
        remaining: line.qty - returnedQty(db, line.id),
      }));

  const showReturn = (response, { sale, error = null, status = 200 }) =>
    response.status(status).render('sales/return', {
      sale,
      lines: linesForReturn(sale.id),
      error,
      formatRands,
      formatStockQty,
      t,
    });

  const parseReturnQty = (line, typed) => {
    const raw = String(typed ?? '').trim();
    if (raw === '') return 0;
    if (line.sell_by === 'WEIGHT') return parseWeight(raw);
    if (!/^\d+$/.test(raw)) throw new Error('bad-qty');
    return Number(raw);
  };

  router.get('/:id/return', (request, response) => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(request.params.id);
    if (!sale) return response.status(404).send('Not found');
    return showReturn(response, { sale });
  });

  router.post('/:id/return', (request, response) => {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(request.params.id);
    if (!sale) return response.status(404).send('Not found');

    const reason = String(request.body.reason ?? '').trim();
    if (reason === '') {
      return showReturn(response, { sale, error: t('sales.returnReasonNeeded'), status: 400 });
    }

    const managerId = verifyManager(db, request.body.manager_name, request.body.manager_pin);
    if (managerId === null) {
      return showReturn(response, { sale, error: t('sales.returnManagerNeeded'), status: 401 });
    }

    let items;
    try {
      items = linesForReturn(sale.id).map((line) => ({
        saleItemId: line.id,
        qty: parseReturnQty(line, request.body[`qty_${line.id}`]),
      }));
    } catch {
      return showReturn(response, { sale, error: t('stock.badQty'), status: 400 });
    }

    try {
      returnSale(db, { saleId: sale.id, items, reason, userId: managerId });
    } catch (error) {
      return showReturn(response, { sale, error: error.message, status: 400 });
    }

    return response.redirect(`/sales/${sale.id}/receipt`);
  });

  // Registered before /:id/receipt so the suffix is never read as part of it.
  router.get('/:id/receipt.escpos', (request, response) => {
    const data = receiptData(db, request.params.id);
    if (!data) return response.status(404).send('Not found');

    response.type('application/octet-stream');
    return response.send(receiptEscPos(receiptText(data, { changeCents: changeFrom(request) })));
  });

  // Voiding is how a mistake is corrected: the sale stays exactly as it was
  // recorded and is marked void on top, so the original is still readable.
  router.post('/:id/void', (request, response) => {
    const sale = db.prepare('SELECT id, sale_number, status FROM sales WHERE id = ?').get(request.params.id);
    if (!sale) return response.status(404).send('Not found');

    const cashier = userFromRequest(db, request);
    if (!cashier) return response.redirect('/login');

    const reason = String(request.body.reason ?? '').trim();
    // A void with no reason is a hole in the day's takings that nobody can
    // explain afterwards.
    if (reason === '') {
      return response.status(400).render('sales/void-refused', { sale, message: t('sales.voidReasonNeeded'), t });
    }

    const managerId = verifyManager(db, request.body.manager_name, request.body.manager_pin);
    if (managerId === null) {
      return response.status(401).render('sales/void-refused', { sale, message: t('sales.voidManagerNeeded'), t });
    }

    // Twice would return the stock twice and invent goods out of nothing.
    if (sale.status === 'VOID') {
      return response.status(400).render('sales/void-refused', { sale, message: t('sales.alreadyVoid'), t });
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE sales SET status = 'VOID', void_reason = ?, voided_by = ?, voided_at = ?
          WHERE id = ? AND status = 'COMPLETE'`
      ).run(reason, managerId, now, sale.id);

      // The goods came back over the counter, so the stock comes back too —
      // as its own movement, because the original one still happened.
      const addMovement = db.prepare(
        `INSERT INTO stock_movements (product_id, type, qty_change, reference, reason, datetime, user_id)
         VALUES (?, 'ADJUSTMENT', ?, ?, ?, ?, ?)`
      );
      for (const line of db
        .prepare('SELECT product_id, qty FROM sale_items WHERE sale_id = ?')
        .all(sale.id)) {
        // An open-price line has no product, so no stock went out and none
        // comes back — the same rule completeSale applies on the way in.
        if (line.product_id == null) continue;
        addMovement.run(
          line.product_id,
          line.qty,
          sale.sale_number,
          `Void of sale ${sale.sale_number}: ${reason}`,
          now,
          managerId
        );
      }

      // Anything that went on an account comes off it, for the same reason the
      // stock comes back: the goods were never bought. Only the credit part of
      // a split sale was ever a debt, so only that part is reversed.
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
          userId: managerId,
        });
      }

      recordAudit(db, {
        userId: managerId,
        action: 'VOID',
        entity: 'sale',
        entityId: sale.id,
        before: { status: 'COMPLETE' },
        after: { sale_number: sale.sale_number, reason },
        now,
      });
    })();

    return response.redirect(`/sales/${sale.id}/receipt`);
  });

  router.get('/:id/receipt', (request, response) => {
    const data = receiptData(db, request.params.id);
    if (!data) return response.status(404).send('Not found');

    return response.render('sales/receipt', {
      text: receiptText(data, { changeCents: changeFrom(request) }),
      saleId: request.params.id,
      status: data.status,
      t,
    });
  });

  return router;
}
