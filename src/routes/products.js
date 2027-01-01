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
  linkChildProduct,
  listParentCandidates,
  costPerChildUnit,
  listBarcodes,
} from '../lib/products.js';
import { changeProductPrice } from '../lib/prices.js';
import { formatRands, parseRands, addPercentage } from '../lib/money.js';
import { importProducts } from '../lib/import-products.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { Refusal, isRefusal, isRefusalOrConstraint, refusalMessage } from '../lib/refusal.js';

const BLANK_PRODUCT = {
  name: '',
  name_gu: '',
  name_hi: '',
  sell_by: 'EACH',
  category_id: null,
  price_cents: 0,
  cost_cents: 0,
};

// Prices are typed in rands and stored in cents. parseRands is the only thing
// that reads a decimal string; nothing here parses money itself.
function fieldsFromForm(body) {
  const name = String(body.name ?? '').trim();
  if (name === '') throw new Refusal('INVALID', t('products.nameNeeded'));
  const sellBy = String(body.sell_by ?? 'EACH');
  if (sellBy !== 'EACH' && sellBy !== 'WEIGHT') throw new Refusal('INVALID', t('products.sellByNeeded'));
  const nameGu = String(body.name_gu ?? '').trim() || null;
  const nameHi = String(body.name_hi ?? '').trim() || null;

  return {
    name,
    name_gu: nameGu,
    name_hi: nameHi,
    sell_by: sellBy,
    // The products table requires one of STD, ZER or EXE. This shop does not
    // classify tax, so every product is stored as ZER and nothing shows it.
    vat_code: 'ZER',
    // Left as the submitted string: the column has INTEGER affinity, so SQLite
    // stores it as a number without any conversion here.
    category_id: body.category_id || null,
    price_cents: parseRands(body.price),
    cost_cents: body.cost ? parseRands(body.cost) : 0,
  };
}

// Barcodes are added, never replaced: a product keeps every code that has ever
// been scanned onto it, so an old carton still rings up.
function applyBarcode(db, productId, body) {
  const barcode = String(body.barcode ?? '').trim();
  if (barcode === '') return;

  // The barcode is UNIQUE across the shop. Look the owner up first so a clash
  // reads as a sentence rather than as a constraint failure.
  const owner = findAnyByBarcode(db, barcode);
  if (owner) {
    // Ids arrive from the URL as text and from the database as numbers.
    if (String(owner.id) === String(productId)) return;
    throw new Refusal('INVALID', t('products.barcodeTaken'));
  }

  addBarcode(db, productId, barcode);
}

// Quick-add is reached from two places and has to go back to whichever one it
// came from. Only the till is recognised, and the path is built here rather
// than taken from the request, so a crafted "return" cannot redirect a cashier
// somewhere off the till.
function returnPath(from, barcode) {
  return from === 'till' ? `/till/added?barcode=${encodeURIComponent(barcode)}` : '/products';
}

// Linking always goes through linkChildProduct, never through a direct write
// of parent_product_id: that function holds the self-parent and one-level-deep
// guards, and a form post must not be able to walk around them.
function applyParentLink(db, childId, body) {
  const parentId = body.parent_product_id;

  if (!parentId) {
    updateProduct(db, childId, { parent_product_id: null, units_per_parent: null });
    return;
  }

  const units = String(body.units_per_parent ?? '').trim();
  if (units === '') {
    throw new Refusal('INVALID', t('products.unitsNeeded'));
  }

  linkChildProduct(db, childId, parentId, units);
}

export function productRoutes(db) {
  const router = express.Router();

  // The catalogue and its prices must not be open to anyone on the wifi who
  // can reach the till PC. Credit and settings already require a session;
  // products join them.
  router.use((request, response, next) => {
    if (!userFromRequest(db, request)) return response.redirect('/login');
    return next();
  });

  // "More options" starts open whenever it holds something, so nothing the
  // shopkeeper entered can hide behind a closed heading — and after a rejected
  // save, because the field that caused it usually lives in there.
  const hasMore = (product, error) =>
    Boolean(
      error ||
        product.sell_by === 'WEIGHT' ||
        product.cost_cents ||
        product.category_id ||
        product.parent_product_id ||
        product.units_per_parent ||
        product.name_gu ||
        product.name_hi
    );

  // What the category's markup would make the shelf price, from the cost of
  // one unit. Shown beside the price, never written into it: the owner always
  // has the final say.
  const suggestedPrice = (product) => {
    if (!product.id || !product.category_id) return null;
    const markup = db
      .prepare('SELECT default_markup_pct FROM categories WHERE id = ?')
      .get(product.category_id)?.default_markup_pct;
    const unitCost = product.parent_product_id ? costPerChildUnit(db, product.id) : product.cost_cents;
    if (markup == null || !(unitCost > 0)) return null;
    return { markup, rands: formatRands(addPercentage(unitCost, markup)) };
  };

  const renderForm = (response, { product, action, title, error = null, status = 200 }) =>
    response.status(status).render('products/form', {
      suggestion: suggestedPrice(product),
      product,
      action,
      title,
      error,
      moreOpen: hasMore(product, error),
      parentCandidates: listParentCandidates(db, product.id ?? null),
      barcodes: product.id ? listBarcodes(db, product.id) : [],
      // formatRands without its leading R: a form input wants 17.50, not
      // R17.50. Dividing by 100 here would be float arithmetic on money.
      priceRands:
        product.price !== undefined
          ? String(product.price)
          : product.id
            ? formatRands(product.price_cents).slice(1)
            : '',
      costRands: formatRands(product.cost_cents).slice(1),
      categories: db.prepare('SELECT id, name FROM categories ORDER BY name').all(),
      t,
    });

  const ownerOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'owner') {
      response.status(403).render('settings/denied', {
        t,
        title: t('products.importTitle'),
        message: t('products.importDenied'),
      });
      return null;
    }
    return user;
  };

  // A cashier can read the catalogue and quick-add an unknown barcode at the
  // till. Adding, editing, hiding and reordering are a manager's job.
  const managerOnly = (request, response, next) => {
    const role = userFromRequest(db, request)?.role;
    if (role === 'manager' || role === 'owner') return next();
    return response.status(403).render('settings/denied', {
      t,
      title: t('products.title'),
      message: t('products.managerOnly'),
    });
  };

  const showImport = (response, { csv = '', error = null, status = 200 }) =>
    response.status(status).render('products/import', { csv, error, t });

  router.get('/new', managerOnly, (request, response) =>
    renderForm(response, {
      product: BLANK_PRODUCT,
      action: '/products',
      title: t('products.newTitle'),
    })
  );

  // Ahead of /:id so "import" is never read as a product id.
  router.get('/import', (request, response) => {
    if (!ownerOr(request, response)) return undefined;
    return showImport(response, {});
  });

  router.post('/import', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    const csv = String(request.body.csv ?? '');
    try {
      importProducts(db, csv);
    } catch (error) {
      if (!isRefusalOrConstraint(error)) throw error;
      return showImport(response, { csv, error: refusalMessage(error), status: 400 });
    }

    return response.redirect('/products');
  });

  router.post('/', managerOnly, (request, response) => {
    try {
      db.transaction(() => {
        const id = createProduct(db, fieldsFromForm(request.body));
        if (request.body.parent_product_id) applyParentLink(db, id, request.body);
        applyBarcode(db, id, request.body);
      })();
    } catch (error) {
      if (!isRefusalOrConstraint(error)) throw error;
      return renderForm(response, {
        product: { ...BLANK_PRODUCT, ...request.body },
        action: '/products',
        title: t('products.newTitle'),
        error: refusalMessage(error),
        status: 400,
      });
    }

    return response.redirect('/products?saved=1');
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
      returnTo: request.query.return === 'till' ? 'till' : '',
      error: null,
      values: null,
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

    let fields;
    try {
      fields = { ...fieldsFromForm(request.body), sell_by: 'EACH' };
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return response.status(400).render('products/quick-add', {
        barcode,
        existing,
        returnTo: request.body.return === 'till' ? 'till' : '',
        error: error.message,
        values: request.body,
        formatRands,
        t,
      });
    }

    if (existing) {
      // Deactivated: the form has just shown the old details and asked for the
      // price to be confirmed, so bring it back at the price that was typed.
      // A new price answers to the same rule and record as the edit form.
      const user = userFromRequest(db, request);
      // The name and cost are the manager's too: the form shows them filled in,
      // so a cashier who changes one has typed over it on purpose.
      const detailsChanged = fields.name !== existing.name || fields.cost_cents !== existing.cost_cents;
      if (user.role === 'cashier' && (fields.price_cents !== existing.price_cents || detailsChanged)) {
        return response.status(400).render('products/quick-add', {
          barcode,
          existing,
          returnTo: request.body.return === 'till' ? 'till' : '',
          error: fields.price_cents !== existing.price_cents ? t('products.priceLocked') : t('products.detailsLocked'),
          values: request.body,
          formatRands,
          t,
        });
      }
      db.transaction(() => {
        // Only what the form showed. The rest of the product (weighed or not,
        // category, translated names) is not on the form and stays as it was.
        const { price_cents, name, cost_cents } = fields;
        updateProduct(db, existing.id, { name, cost_cents });
        changeProductPrice(db, existing.id, price_cents, user.id);
        reactivateProduct(db, existing.id);
      })();
      return response.redirect(returnPath(request.body.return, barcode));
    }

    // One transaction: a product without its barcode would be invisible to the
    // scan that created it.
    try {
      db.transaction(() => {
        const id = createProduct(db, fields);
        addBarcode(db, id, barcode);
      })();
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return response.status(400).render('products/quick-add', {
        barcode,
        existing,
        returnTo: request.body.return === 'till' ? 'till' : '',
        error: error.message,
        values: request.body,
        formatRands,
        t,
      });
    }

    return response.redirect(returnPath(request.body.return, barcode));
  });

  const showTiles = (response, { error = null, status = 200 } = {}) =>
    response.status(status).render('products/tiles', {
      products: listProducts(db),
      tiles: listTiles(db),
      error,
      t,
    });

  router.get('/tiles', managerOnly, (request, response) => showTiles(response));

  // Also registered ahead of POST /:id, which would otherwise treat "tiles"
  // as a product id.
  router.post('/tiles', managerOnly, (request, response) => {
    const positions = Object.entries(request.body).filter(([key]) => key.startsWith('order_'));
    const unreadable = positions.some(([, value]) => {
      const position = String(value).trim();
      return position !== '' && !/^[1-9]\d{0,3}$/.test(position);
    });
    if (unreadable) return showTiles(response, { error: t('tiles.badPosition'), status: 400 });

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

  router.get('/:id/edit', managerOnly, (request, response) => {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(request.params.id);
    if (!product) return response.status(404).send('Not found');

    return renderForm(response, {
      product,
      action: `/products/${product.id}`,
      title: t('products.editTitle'),
    });
  });

  router.post('/:id', managerOnly, (request, response) => {
    const { id } = request.params;
    const user = userFromRequest(db, request);
    const current = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!current) return response.status(404).send('Not found');

    try {
      const fields = fieldsFromForm(request.body);
      // The dedicated prices screen already records a shelf-price change.
      // This form used not to, so a cashier could move what everyone pays
      // tomorrow and leave no trace.
      if (fields.price_cents !== current.price_cents && user.role === 'cashier') {
        return renderForm(response, {
          product: current,
          action: `/products/${id}`,
          title: t('products.editTitle'),
          error: t('products.priceLocked'),
          status: 400,
        });
      }

      // One transaction: a rejected link or barcode must not leave the name and
      // price edits applied on their own.
      db.transaction(() => {
        const { price_cents, ...rest } = fields;
        updateProduct(db, id, rest);
        if (price_cents !== current.price_cents) {
          changeProductPrice(db, id, price_cents, user.id);
        }
        applyParentLink(db, id, request.body);
        applyBarcode(db, id, request.body);
      })();
    } catch (error) {
      if (!isRefusalOrConstraint(error)) throw error;
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      return renderForm(response, {
        product,
        action: `/products/${id}`,
        title: t('products.editTitle'),
        error: refusalMessage(error),
        status: 400,
      });
    }

    return response.redirect('/products?saved=1');
  });

  router.post('/:id/deactivate', managerOnly, (request, response) => {
    deactivateProduct(db, request.params.id);
    response.redirect('/products');
  });

  // Back to the deactivated view, which is where the button was pressed.
  router.post('/:id/reactivate', managerOnly, (request, response) => {
    reactivateProduct(db, request.params.id);
    response.redirect('/products?deactivated=1');
  });

  router.get('/', (request, response) => {
    const search = request.query.q ?? '';
    const includeDeactivated = request.query.deactivated === '1';
    const products = listProducts(db, search, includeDeactivated).map((product) => ({
      ...product,
      unitCostCents: product.parent_product_id ? costPerChildUnit(db, product.id) : product.cost_cents,
    }));
    response.render('products/list', {
      products,
      search,
      includeDeactivated,
      isOwner: userFromRequest(db, request)?.role === 'owner',
      canEdit: ['manager', 'owner'].includes(userFromRequest(db, request)?.role),
      saved: request.query.saved === '1',
      formatRands,
      t,
    });
  });

  return router;
}
