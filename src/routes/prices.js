import express from 'express';
import { searchByName } from '../lib/products.js';
import { changeProductPrice, priceHistory } from '../lib/prices.js';
import { formatRands, parseRands } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

// Shelf prices are the shop's margin. The owner sets them — not a manager,
// who can already authorise a discount but cannot move the price everyone
// pays tomorrow.
export function pricesRoutes(db) {
  const router = express.Router();

  const ownerOr = (request, response) => {
    const user = userFromRequest(db, request);
    // Not signed in is a detour; not allowed is an answer.
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'owner') {
      response.status(403).render('settings/denied', { t });
      return null;
    }
    return user;
  };

  const showPrices = (response, { search, error = null, status = 200 }) => {
    const products = search === '' ? [] : searchByName(db, search);

    return response.status(status).render('prices/index', {
      search,
      // The last change, so the owner can see what a price used to be without
      // opening anything.
      products: products.map((product) => ({
        ...product,
        lastChange: priceHistory(db, product.id, 1)[0] ?? null,
      })),
      error,
      formatRands,
      t,
    });
  };

  router.get('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    return showPrices(response, { search: String(request.query.q ?? '').trim() });
  });

  router.post('/:id', (request, response) => {
    const owner = ownerOr(request, response);
    if (!owner) return undefined;

    const search = String(request.body.q ?? '').trim();
    const typed = String(request.body.price ?? '').trim();

    let priceCents;
    try {
      priceCents = parseRands(typed);
    } catch {
      return showPrices(response, { search, error: t('prices.badPrice'), status: 400 });
    }
    // A shelf price of nothing would give the goods away on every sale from
    // now on, not just this one.
    if (priceCents <= 0) {
      return showPrices(response, { search, error: t('prices.badPrice'), status: 400 });
    }

    changeProductPrice(db, request.params.id, priceCents, owner.id);

    return response.redirect(`/prices?q=${encodeURIComponent(search)}`);
  });

  return router;
}
