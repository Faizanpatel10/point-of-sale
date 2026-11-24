import express from 'express';
import { getSettings, saveSettings, PAPER_SIZES } from '../lib/settings.js';
import { parseRands, formatRands } from '../lib/money.js';
import { isRefusal } from '../lib/refusal.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

// What the shop is called and where it is are what a receipt is built from.
// Changing them is an owner's decision, not something to be done mid-shift,
// so a manager is turned away here as firmly as a cashier.
const SHOP_KEYS = ['shop_name', 'shop_address', 'receipt_paper_mm'];

const formatThreshold = (cents) => {
  const parsed = Number.parseInt(String(cents ?? '2000'), 10);
  return formatRands(Number.isNaN(parsed) ? 2000 : parsed).slice(1);
};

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
      response.status(403).render('settings/denied', {
        t,
        title: t('settings.title'),
        message: t('settings.ownerOnly'),
      });
      return null;
    }
    return user;
  };

  const showForm = (response, { settings, thresholdInput, error = null, status = 200, saved = false }) =>
    response.status(status).render('settings/index', {
      settings,
      thresholdInput: thresholdInput ?? formatThreshold(settings.adjustment_threshold_cents),
      paperSizes: PAPER_SIZES,
      error,
      saved,
      t,
    });

  router.get('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    return showForm(response, { settings: getSettings(db), saved: request.query.saved === '1' });
  });

  router.post('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    const submitted = Object.fromEntries(
      SHOP_KEYS.map((key) => [key, String(request.body[key] ?? '').trim()])
    );
    const thresholdRaw = request.body.adjustment_threshold;
    const thresholdText = thresholdRaw === undefined ? '' : String(thresholdRaw).trim();

    // A width nothing can print would cut the total off the edge of every
    // receipt, so nothing is saved until this is one of the rolls that exist.
    if (!PAPER_SIZES.includes(submitted.receipt_paper_mm)) {
      return showForm(response, {
        settings: { ...getSettings(db), ...submitted },
        thresholdInput: thresholdText || undefined,
        error: t('settings.badPaper'),
        status: 400,
      });
    }

    if (thresholdText !== '') {
      let cents;
      try {
        cents = parseRands(thresholdText);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        return showForm(response, {
          settings: { ...getSettings(db), ...submitted },
          thresholdInput: thresholdText,
          error: t('settings.badThreshold'),
          status: 400,
        });
      }
      submitted.adjustment_threshold_cents = String(cents);
    }

    saveSettings(db, submitted);
    return response.redirect('/settings?saved=1');
  });

  return router;
}
