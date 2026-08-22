import express from 'express';
import { parseWeight } from '../lib/weight.js';
import {
  stockLevel,
  receiveStock,
  writeOffWaste,
  takeForPersonal,
  countStock,
  listStock,
  listMovements,
  formatStockQty,
} from '../lib/stock.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { formatWhen } from '../lib/when.js';

function parseUnits(typed) {
  const raw = String(typed ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error('bad-qty');
  }
  return Number(raw);
}

function parseQty(product, typed) {
  return product.sell_by === 'WEIGHT' ? parseWeight(String(typed ?? '').trim()) : parseUnits(typed);
}

export function stockRoutes(db) {
  const router = express.Router();

  router.use((request, response, next) =>
    userFromRequest(db, request) ? next() : response.redirect('/login')
  );

  const productOf = (id) => db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);

  const showProduct = (response, { product, error = null, status = 200 }) =>
    response.status(status).render('stock/product', {
      product,
      level: stockLevel(db, product.id),
      movements: listMovements(db, product.id),
      error,
      formatStockQty,
      formatWhen,
      t,
    });

  router.get('/', (request, response) => {
    const search = String(request.query.q ?? '').trim();
    return response.render('stock/list', {
      products: listStock(db, search),
      search,
      formatStockQty,
      t,
    });
  });

  router.get('/:id', (request, response) => {
    const product = productOf(request.params.id);
    if (!product) return response.status(404).send('Not found');
    return showProduct(response, { product });
  });

  router.post('/:id', (request, response) => {
    const product = productOf(request.params.id);
    if (!product) return response.status(404).send('Not found');

    const user = userFromRequest(db, request);
    const kind = request.body.kind;
    const reason = request.body.reason;

    try {
      const qty = parseQty(product, request.body.qty);
      if (kind === 'receive') {
        receiveStock(db, { productId: product.id, qty, reason, userId: user.id });
      } else if (kind === 'waste') {
        writeOffWaste(db, { productId: product.id, qty, reason, userId: user.id });
      } else if (kind === 'personal') {
        takeForPersonal(db, { productId: product.id, qty, reason, userId: user.id });
      } else if (kind === 'count') {
        countStock(db, { productId: product.id, counted: qty, reason, userId: user.id });
      } else {
        return response.redirect(`/stock/${product.id}`);
      }
    } catch (error) {
      const message = error.message === 'bad-qty' || /Invalid weight/.test(error.message)
        ? t('stock.badQty')
        : error.message;
      return showProduct(response, { product, error: message, status: 400 });
    }

    return response.redirect(`/stock/${product.id}`);
  });

  return router;
}
