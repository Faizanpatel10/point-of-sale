import express from 'express';
import { receiptData, receiptText, receiptEscPos } from '../lib/receipt.js';
import { formatRands } from '../lib/money.js';
import { parseWeight } from '../lib/weight.js';
import { verifyManager, managerRefusal } from '../lib/users.js';
import { Refusal, isRefusal, isRefusalOrConstraint, refusalMessage } from '../lib/refusal.js';
import { voidSale } from '../lib/sales.js';
import { returnSale, returnedQty } from '../lib/returns.js';
import { formatStockQty } from '../lib/stock.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { shopDate, shopTime, shopDayBounds } from '../lib/when.js';
import { currentOpenShift } from '../lib/shifts.js';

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
    const search = String(request.query.q ?? '').trim();
    const date = String(request.query.date ?? '').trim();
    const listRecent = () =>
      db
        .prepare(
          `SELECT id, sale_number, datetime, total_cents, status
             FROM sales ORDER BY id DESC LIMIT 50`
        )
        .all();

    if (search !== '') {
      const padded = /^\d+$/.test(search)
        ? String(Number.parseInt(search, 10)).padStart(4, '0')
        : search;
      const sale = db
        .prepare('SELECT id FROM sales WHERE sale_number = ? OR sale_number = ?')
        .get(search, padded);
      if (!sale) {
        return response.status(400).render('sales/list', {
          sales: listRecent(),
          search,
          date: '',
          error: t('sales.notFound'),
          formatRands,
          shopDate,
          shopTime,
          t,
        });
      }
      return response.redirect(`/sales/${sale.id}/receipt`);
    }

    if (date !== '') {
      let bounds;
      try {
        bounds = shopDayBounds(date);
      } catch {
        return response.status(400).render('sales/list', {
          sales: listRecent(),
          search: '',
          date,
          error: t('reports.badDate'),
          formatRands,
          shopDate,
          shopTime,
          t,
        });
      }
      const sales = db
        .prepare(
          `SELECT id, sale_number, datetime, total_cents, status
             FROM sales
            WHERE datetime >= ? AND datetime < ?
            ORDER BY id DESC`
        )
        .all(bounds.from, bounds.to);
      return response.render('sales/list', {
        sales,
        search: '',
        date,
        error: null,
        formatRands,
        shopDate,
        shopTime,
        t,
      });
    }

    return response.render('sales/list', {
      sales: listRecent(),
      search: '',
      date: '',
      error: null,
      formatRands,
      shopDate,
      shopTime,
      t,
    });
  });

  const linesForReturn = (saleId) =>
    db
      .prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id')
      .all(saleId)
      .map((line) => ({
        ...line,
        remaining: line.qty - returnedQty(db, line.id),
      }));

  const paidByCard = (saleId) =>
    db.prepare("SELECT 1 FROM payments WHERE sale_id = ? AND method = 'CARD'").get(saleId) !== undefined;

  const showReturn = (response, { sale, error = null, status = 200 }) =>
    response.status(status).render('sales/return', {
      sale,
      paidByCard: paidByCard(sale.id),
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
    if (!/^\d+$/.test(raw)) throw new Refusal('BAD_QTY', 'bad-qty');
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

    // Cash handed back has to come out of a drawer that is being counted.
    if (!currentOpenShift(db)) {
      return showReturn(response, { sale, error: t('sales.returnNoShift'), status: 400 });
    }

    const refundMethod = String(request.body.refund_method ?? '');
    if (paidByCard(sale.id) && refundMethod !== 'CASH' && refundMethod !== 'CARD') {
      return showReturn(response, { sale, error: t('sales.refundMethodNeeded'), status: 400 });
    }

    const managerId = verifyManager(db, request.body.manager_name, request.body.manager_pin);
    if (managerId === null) {
      const error = managerRefusal(request.body.manager_name, t('sales.returnManagerNeeded'));
      return showReturn(response, { sale, error, status: 401 });
    }

    let items;
    try {
      items = linesForReturn(sale.id).map((line) => ({
        saleItemId: line.id,
        qty: parseReturnQty(line, request.body[`qty_${line.id}`]),
      }));
    } catch (error) {
      if (!isRefusal(error, 'BAD_QTY')) throw error;
      return showReturn(response, { sale, error: t('stock.badQty'), status: 400 });
    }

    try {
      returnSale(db, { saleId: sale.id, items, reason, userId: managerId, refundMethod: refundMethod || undefined });
    } catch (error) {
      if (!isRefusalOrConstraint(error)) throw error;
      return showReturn(response, { sale, error: refusalMessage(error), status: 400 });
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
    const sale = db.prepare('SELECT id, sale_number FROM sales WHERE id = ?').get(request.params.id);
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
      const message = managerRefusal(request.body.manager_name, t('sales.voidManagerNeeded'));
      return response.status(401).render('sales/void-refused', { sale, message, t });
    }

    // The UPDATE inside voidSale is the gate. A SELECT of VOID here would
    // miss two callers who both still saw COMPLETE.
    let voided;
    try {
      voided = voidSale(db, { saleId: sale.id, reason, userId: managerId });
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return response.status(400).render('sales/void-refused', { sale, message: error.message, t });
    }
    if (!voided) {
      const returned = db.prepare('SELECT 1 FROM refunds WHERE sale_id = ?').get(sale.id);
      const message = returned ? t('sales.voidAfterReturn') : t('sales.alreadyVoid');
      return response.status(400).render('sales/void-refused', { sale, message, t });
    }

    return response.redirect(`/sales/${sale.id}/receipt`);
  });

  router.get('/:id/receipt', (request, response) => {
    const data = receiptData(db, request.params.id);
    if (!data) return response.status(404).send('Not found');

    // The till splits a refund between the drawer and the account itself, so
    // the person handing the money back has to be shown how much is cash.
    const refunds = db
      .prepare('SELECT datetime, amount_cents, method FROM refunds WHERE sale_id = ? ORDER BY id')
      .all(request.params.id);

    return response.render('sales/receipt', {
      text: receiptText(data, { changeCents: changeFrom(request) }),
      saleId: request.params.id,
      status: data.status,
      refunds,
      t,
    });
  });

  return router;
}
