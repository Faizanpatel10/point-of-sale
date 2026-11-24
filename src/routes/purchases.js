import express from 'express';
import {
  findOrCreateSupplier,
  listSuppliers,
  recordPurchase,
  listPurchases,
  getPurchase,
  marginAlerts,
  formatMarginPct,
} from '../lib/purchases.js';
import { listProducts } from '../lib/products.js';
import { parseRands, formatRands } from '../lib/money.js';
import { shopToday } from '../lib/when.js';
import { userFromRequest } from '../lib/session.js';
import { isRefusalOrConstraint, refusalMessage } from '../lib/refusal.js';
import { t } from '../lib/strings.js';

const LINE_SLOTS = 5;

const parseWhole = (raw) => {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  return Number(text);
};

export function purchasesRoutes(db) {
  const router = express.Router();

  const managerOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'manager' && user.role !== 'owner') {
      response.status(403).render('settings/denied', {
        t,
        title: t('purchases.title'),
        message: t('purchases.denied'),
      });
      return null;
    }
    return user;
  };

  router.get('/', (request, response) => {
    if (!managerOr(request, response)) return undefined;
    return response.render('purchases/index', {
      purchases: listPurchases(db),
      alerts: marginAlerts(db),
      formatRands,
      formatMarginPct,
      t,
    });
  });

  const showNew = (response, { error = null, status = 200, draft = {} } = {}) =>
    response.status(status).render('purchases/new', {
      suppliers: listSuppliers(db),
      products: listProducts(db, '', false),
      slots: LINE_SLOTS,
      draft: {
        supplier_name: draft.supplier_name ?? '',
        invoice_number: draft.invoice_number ?? '',
        date: draft.date ?? shopToday(),
      },
      error,
      formatRands,
      t,
    });

  router.get('/new', (request, response) => {
    if (!managerOr(request, response)) return undefined;
    return showNew(response);
  });

  router.post('/', (request, response) => {
    const user = managerOr(request, response);
    if (!user) return undefined;

    const draft = {
      supplier_name: String(request.body.supplier_name ?? '').trim(),
      invoice_number: String(request.body.invoice_number ?? '').trim(),
      date: String(request.body.date ?? '').trim(),
    };

    try {
      const items = [];
      for (let i = 0; i < LINE_SLOTS; i += 1) {
        const productIdRaw = String(request.body[`product_id_${i}`] ?? '').trim();
        if (productIdRaw === '') continue;
        const productId = parseWhole(productIdRaw);
        const qtyPacks = parseWhole(request.body[`qty_packs_${i}`]);
        const packSize = parseWhole(request.body[`pack_size_${i}`] || '1');
        const costRaw = String(request.body[`cost_per_pack_${i}`] ?? '').trim();
        const costPerPackCents = parseRands(costRaw);
        const priceRaw = String(request.body[`new_price_${i}`] ?? '').trim();
        const newPriceCents = priceRaw === '' ? null : parseRands(priceRaw);
        items.push({ productId, qtyPacks, packSize, costPerPackCents, newPriceCents });
      }

      const supplierId = findOrCreateSupplier(db, { name: draft.supplier_name });
      const result = recordPurchase(db, {
        supplierId,
        invoiceNumber: draft.invoice_number,
        date: draft.date,
        items,
        userId: user.id,
      });
      return response.redirect(`/purchases/${result.purchaseId}`);
    } catch (error) {
      if (!isRefusalOrConstraint(error)) throw error;
      return showNew(response, { error: refusalMessage(error), status: 400, draft });
    }
  });

  router.get('/:id', (request, response) => {
    if (!managerOr(request, response)) return undefined;
    const purchase = getPurchase(db, Number(request.params.id));
    if (!purchase) return response.status(404).send('Not found');
    const squeezed = purchase.items.filter((item) => item.marginTenths < 100);
    return response.render('purchases/show', {
      purchase,
      squeezed,
      formatRands,
      formatMarginPct,
      t,
    });
  });

  return router;
}
