import express from 'express';
import { findByBarcode } from '../lib/products.js';
import { addLine, cartTotal } from '../lib/cart.js';
import { formatRands } from '../lib/money.js';
import { t } from '../lib/strings.js';

// The cart lives in memory, one per running till, and is deliberately not
// written to the database until the sale completes. A cart is not money yet:
// an abandoned one should leave no trace, and a power cut mid-scan should lose
// nothing that was ever owed.
//
// One cart per app instance means two browser tabs share it, which is right
// for a shop with one counter and one cashier.
export function tillRoutes(db) {
  const router = express.Router();
  let cart = [];

  const showTill = (response) =>
    response.render('till/index', {
      cart,
      totalRands: formatRands(cartTotal(cart)),
      formatRands,
      t,
    });

  router.get('/', (request, response) => showTill(response));

  router.post('/scan', (request, response) => {
    const barcode = String(request.body.barcode ?? '').trim();
    if (barcode === '') return response.redirect('/till');

    const product = findByBarcode(db, barcode);

    // An unknown barcode is a real product in the customer's hand, so the till
    // sends the cashier to add it rather than refusing the scan. return=till
    // is how quick-add knows to send them back here afterwards.
    if (!product) {
      return response.redirect(
        `/products/quick-add?barcode=${encodeURIComponent(barcode)}&return=till`
      );
    }

    cart = addLine(cart, product, 1);
    return response.redirect('/till');
  });

  // Where quick-add sends the cashier once the product exists. It adds the
  // item and immediately redirects, so the address bar is back on /till and a
  // refresh cannot add the same thing twice.
  router.get('/added', (request, response) => {
    const product = findByBarcode(db, String(request.query.barcode ?? ''));
    if (product) cart = addLine(cart, product, 1);

    return response.redirect('/till');
  });

  return router;
}
