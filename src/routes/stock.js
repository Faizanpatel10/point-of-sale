import express from 'express';
import { parseWeight } from '../lib/weight.js';
import {
  stockLevel,
  receiveStock,
  writeOffWaste,
  takeForPersonal,
  countStock,
  breakPack,
  listStock,
  listMovements,
  formatStockQty,
  setReorderLevel,
  lowStock,
} from '../lib/stock.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { formatWhen } from '../lib/when.js';
import { Refusal, isRefusal, isRefusalOrConstraint, refusalMessage } from '../lib/refusal.js';

function parseUnits(typed) {
  const raw = String(typed ?? '').trim();
  if (!/^\d{1,6}$/.test(raw)) {
    throw new Refusal('BAD_QTY', 'bad-qty');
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

  // Every stock change moves what the shop is worth on paper, and a write-off
  // is the easiest place to hide goods that walked out. Counting what is on
  // the shelf is open to all; changing it is a manager's.
  const canChange = (user) => user.role === 'manager' || user.role === 'owner';

  const showProduct = (response, { product, user, error = null, status = 200 }) => {
    const parentPack =
      product.parent_product_id != null && product.units_per_parent > 0
        ? db.prepare('SELECT id, name FROM products WHERE id = ? AND active = 1').get(product.parent_product_id)
        : null;
    return response.status(status).render('stock/product', {
      product,
      parentPack: parentPack ? { ...parentPack, level: stockLevel(db, parentPack.id) } : null,
      canChange: canChange(user),
      level: stockLevel(db, product.id),
      movements: listMovements(db, product.id),
      error,
      formatStockQty,
      formatWhen,
      t,
    });
  };

  router.get('/', (request, response) => {
    const search = String(request.query.q ?? '').trim();
    return response.render('stock/list', {
      products: listStock(db, search),
      search,
      formatStockQty,
      t,
    });
  });

  router.get('/low', (request, response) =>
    response.render('stock/low', { products: lowStock(db), formatStockQty, t })
  );

  router.get('/:id', (request, response) => {
    const product = productOf(request.params.id);
    if (!product) return response.status(404).send('Not found');
    return showProduct(response, { product, user: userFromRequest(db, request) });
  });

  router.post('/:id', (request, response) => {
    const product = productOf(request.params.id);
    if (!product) return response.status(404).send('Not found');

    const user = userFromRequest(db, request);
    if (!canChange(user)) {
      return response.status(403).render('settings/denied', {
        t,
        title: t('stock.title'),
        message: t('stock.denied'),
      });
    }
    const kind = request.body.kind;
    const reason = request.body.reason;

    try {
      if (kind === 'reorder') {
        const typed = String(request.body.qty ?? '').trim();
        setReorderLevel(db, { productId: product.id, level: typed === '' ? null : parseQty(product, typed) });
        return response.redirect(`/stock/${product.id}`);
      }
      if (kind === 'break_pack') {
        const packs = parseUnits(request.body.qty);
        breakPack(db, { childProductId: product.id, packs, userId: user.id });
        return response.redirect(`/stock/${product.id}`);
      }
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
      if (!isRefusalOrConstraint(error)) throw error;
      const message = isRefusal(error, 'BAD_QTY') ? t('stock.badQty') : refusalMessage(error);
      return showProduct(response, { product, user, error: message, status: 400 });
    }

    return response.redirect(`/stock/${product.id}`);
  });

  return router;
}
