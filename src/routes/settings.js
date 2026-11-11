import express from 'express';
import { getSettings, saveSettings, PAPER_SIZES } from '../lib/settings.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { isVatNumber } from '../lib/vat.js';

// What the shop is called, where it is, and its VAT number are what a tax
// invoice is built from. Changing them is an owner's decision, not something
// to be done mid-shift, so a manager is turned away here as firmly as a
// cashier.
const SHOP_KEYS = ['shop_name', 'shop_address', 'vat_number', 'receipt_paper_mm'];

export function settingsRoutes(db) {
  const router = express.Router();

  const ownerOr = (request, response) => {
    const user = userFromRequest(db, request);
    // Not signed in is a different thing from not allowed: one is a detour,
    // the other is an answer.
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

  const showForm = (response, { settings, error = null, status = 200 }) =>
    response.status(status).render('settings/index', {
      settings,
      paperSizes: PAPER_SIZES,
      error,
      t,
    });

  router.get('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    return showForm(response, { settings: getSettings(db) });
  });

  router.post('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    const submitted = Object.fromEntries(
      SHOP_KEYS.map((key) => [key, String(request.body[key] ?? '').trim()])
    );

    // A width nothing can print would cut the total off the edge of every
    // receipt, so nothing is saved until this is one of the rolls that exist.
    if (!PAPER_SIZES.includes(submitted.receipt_paper_mm)) {
      return showForm(response, {
        settings: { ...getSettings(db), ...submitted },
        error: t('settings.badPaper'),
        status: 400,
      });
    }

    // Printed on every tax invoice, so a mistyped number is refused here
    // rather than discovered by SARS.
    if (submitted.vat_number !== '' && !isVatNumber(submitted.vat_number)) {
      return showForm(response, {
        settings: { ...getSettings(db), ...submitted },
        error: t('settings.badVatNumber'),
        status: 400,
      });
    }

    saveSettings(db, submitted);
    return response.redirect('/settings');
  });

  return router;
}
