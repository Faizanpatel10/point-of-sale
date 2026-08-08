import express from 'express';
import { receiptData, receiptText, receiptEscPos } from '../lib/receipt.js';
import { formatRands } from '../lib/money.js';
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

  router.get('/', (request, response) => {
    const sales = db
      .prepare(
        `SELECT id, sale_number, datetime, total_cents, status
           FROM sales ORDER BY id DESC LIMIT 50`
      )
      .all();
    response.render('sales/list', { sales, formatRands, t });
  });

  // Registered before /:id/receipt so the suffix is never read as part of it.
  router.get('/:id/receipt.escpos', (request, response) => {
    const data = receiptData(db, request.params.id);
    if (!data) return response.status(404).send('Not found');

    response.type('application/octet-stream');
    return response.send(receiptEscPos(receiptText(data, { changeCents: changeFrom(request) })));
  });

  router.get('/:id/receipt', (request, response) => {
    const data = receiptData(db, request.params.id);
    if (!data) return response.status(404).send('Not found');

    return response.render('sales/receipt', {
      text: receiptText(data, { changeCents: changeFrom(request) }),
      saleId: request.params.id,
      t,
    });
  });

  return router;
}
