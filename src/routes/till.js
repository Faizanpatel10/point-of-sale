import express from 'express';
import { findByBarcode, listTiles, searchByName } from '../lib/products.js';
import { addLine, changeQty, removeLine, cartTotal } from '../lib/cart.js';
import { parseWeight } from '../lib/weight.js';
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

  const findProduct = (id) =>
    db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);

  const showTill = (response, { search = '', status = 200, error = null } = {}) =>
    response.status(status).render('till/index', {
      cart,
      search,
      error,
      // Only when searching: the grid is what the cashier looks at otherwise,
      // and a list of every product would bury it.
      results: search === '' ? [] : searchByName(db, search),
      tiles: listTiles(db),
      totalRands: formatRands(cartTotal(cart)),
      formatRands,
      t,
    });

  router.get('/', (request, response) =>
    showTill(response, { search: String(request.query.q ?? '') })
  );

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

  // Adding by tile or from a search result.
  router.post('/add', (request, response) => {
    const product = findProduct(request.body.product_id);
    if (!product) return response.redirect('/till');

    if (product.sell_by === 'WEIGHT') {
      const typed = String(request.body.weight ?? '').trim();

      // Weighed goods cannot be added blind: the amount on the scale is part of
      // the price, so the till asks before the item joins the sale.
      if (typed === '') return response.redirect(`/till/weigh?product_id=${product.id}`);

      try {
        cart = addLine(cart, product, parseWeight(typed));
      } catch {
        // Refused rather than guessed. Treating an unreadable weight as zero
        // would sell the goods for nothing.
        return showTill(response, { status: 400, error: t('till.badWeight') });
      }

      return response.redirect('/till');
    }

    cart = addLine(cart, product, 1);
    return response.redirect('/till');
  });

  // Quantity is edited on the line rather than the product: an EACH line takes
  // units and a WEIGHT line takes grams, which is what the line already holds.
  router.post('/line/:index', (request, response) => {
    const index = Number.parseInt(request.params.index, 10);
    const typed = String(request.body.qty ?? '').trim();

    // Digits only, checked before parsing. parseInt reads "2.9" as 2 and would
    // quietly charge for two of something the cashier meant three of; grams
    // would round the same way. Anything else leaves the sale as it was.
    if (Number.isInteger(index) && /^\d+$/.test(typed)) {
      cart = changeQty(cart, index, Number.parseInt(typed, 10));
    }

    return response.redirect('/till');
  });

  router.post('/line/:index/remove', (request, response) => {
    const index = Number.parseInt(request.params.index, 10);
    if (Number.isInteger(index)) cart = removeLine(cart, index);

    return response.redirect('/till');
  });

  router.get('/weigh', (request, response) => {
    const product = findProduct(request.query.product_id);
    if (!product) return response.redirect('/till');

    return response.render('till/weigh', { product, formatRands, t });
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
