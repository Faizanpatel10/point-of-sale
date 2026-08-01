import express from 'express';
import { listProducts } from '../lib/products.js';
import { formatRands } from '../lib/money.js';
import { t } from '../lib/strings.js';

export function productRoutes(db) {
  const router = express.Router();

  router.get('/', (request, response) => {
    const search = request.query.q ?? '';
    response.render('products/list', {
      products: listProducts(db, search),
      search,
      formatRands,
      t,
    });
  });

  return router;
}
