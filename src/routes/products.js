import express from 'express';
import {
  listProducts,
  createProduct,
  updateProduct,
  deactivateProduct,
  reactivateProduct,
  findAnyByBarcode,
  addBarcode,
  listTiles,
} from '../lib/products.js';
import { formatRands, parseRands } from '../lib/money.js';
import { t } from '../lib/strings.js';

const BLANK_PRODUCT = {
  name: '',
  sell_by: 'EACH',
  vat_code: 'STD',
  category_id: null,
  price_cents: 0,
  cost_cents: 0,
};

// Prices are typed in rands and stored in cents. parseRands is the only thing
// that reads a decimal string; nothing here parses money itself.
function fieldsFromForm(body) {
  return {
    name: body.name,
    sell_by: body.sell_by ?? 'EACH',
    vat_code: body.vat_code,
    // Left as the submitted string: the column has INTEGER affinity, so SQLite
    // stores it as a number without any conversion here.
    category_id: body.category_id || null,
    price_cents: parseRands(body.price),
    cost_cents: body.cost ? parseRands(body.cost) : 0,
  };
}

export function productRoutes(db) {
  const router = express.Router();

  const renderForm = (response, { product, action, title, error = null }) =>
    response.render('products/form', {
      product,
      action,
      title,
      error,
      // formatRands without its leading R: a form input wants 17.50, not
      // R17.50. Dividing by 100 here would be float arithmetic on money.
      priceRands: formatRands(product.price_cents).slice(1),
      costRands: formatRands(product.cost_cents).slice(1),
      categories: db.prepare('SELECT id, name FROM categories ORDER BY name').all(),
      t,
    });

  router.get('/new', (request, response) =>
    renderForm(response, {
      product: BLANK_PRODUCT,
      action: '/products',
      title: t('products.newTitle'),
    })
  );

  router.post('/', (request, response) => {
    createProduct(db, fieldsFromForm(request.body));
    response.redirect('/products');
  });

  // Registered before the /:id routes so that "quick-add" is never read as an id.
  router.get('/quick-add', (request, response) => {
    const barcode = request.query.barcode ?? '';
    const existing = findAnyByBarcode(db, barcode);

    // An active product means the scan should have found it already; send the
    // user to the full editor rather than a second way of changing it.
    if (existing?.active) return response.redirect(`/products/${existing.id}/edit`);

    return response.render('products/quick-add', {
      barcode,
      existing,
      formatRands,
      t,
    });
  });

  router.post('/quick-add', (request, response) => {
    const { barcode } = request.body;
    const existing = findAnyByBarcode(db, barcode);

    // The barcode is UNIQUE, so an active owner means this is not a new
    // product at all. Send the user to the editor instead of failing on a
    // constraint they cannot see.
    if (existing?.active) return response.redirect(`/products/${existing.id}/edit`);

    const fields = { ...fieldsFromForm(request.body), sell_by: 'EACH' };

    if (existing) {
      // Deactivated: the form has just shown the old details and asked for the
      // price to be confirmed, so bring it back at the price that was typed.
      db.transaction(() => {
        updateProduct(db, existing.id, fields);
        reactivateProduct(db, existing.id);
      })();
      return response.redirect('/products');
    }

    // One transaction: a product without its barcode would be invisible to the
    // scan that created it.
    db.transaction(() => {
      const id = createProduct(db, fields);
      addBarcode(db, id, barcode);
    })();

    return response.redirect('/products');
  });

  router.get('/tiles', (request, response) => {
    response.render('products/tiles', {
      products: listProducts(db),
      tiles: listTiles(db),
      t,
    });
  });

  // Also registered ahead of POST /:id, which would otherwise treat "tiles"
  // as a product id.
  router.post('/tiles', (request, response) => {
    const positions = Object.entries(request.body).filter(([key]) => key.startsWith('order_'));

    db.transaction(() => {
      for (const [key, value] of positions) {
        const id = key.slice('order_'.length);
        const position = String(value).trim();
        // A blank box means "not on the grid" rather than position zero.
        updateProduct(db, id, { tile_order: position === '' ? null : position });
      }
    })();

    response.redirect('/products/tiles');
  });

  router.get('/:id/edit', (request, response) => {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(request.params.id);
    if (!product) return response.status(404).send('Not found');

    return renderForm(response, {
      product,
      action: `/products/${product.id}`,
      title: t('products.editTitle'),
    });
  });

  router.post('/:id', (request, response) => {
    updateProduct(db, request.params.id, fieldsFromForm(request.body));
    response.redirect('/products');
  });

  router.post('/:id/deactivate', (request, response) => {
    deactivateProduct(db, request.params.id);
    response.redirect('/products');
  });

  // Back to the deactivated view, which is where the button was pressed.
  router.post('/:id/reactivate', (request, response) => {
    reactivateProduct(db, request.params.id);
    response.redirect('/products?deactivated=1');
  });

  router.get('/', (request, response) => {
    const search = request.query.q ?? '';
    const includeDeactivated = request.query.deactivated === '1';
    response.render('products/list', {
      products: listProducts(db, search, includeDeactivated),
      search,
      includeDeactivated,
      formatRands,
      t,
    });
  });

  return router;
}
