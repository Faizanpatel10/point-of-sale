import express from 'express';
import { openShift, closeShift, currentOpenShift, expectedCash } from '../lib/shifts.js';
import { formatRands, parseRands } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

export function shiftRoutes(db) {
  const router = express.Router();

  router.use((request, response, next) =>
    userFromRequest(db, request) ? next() : response.redirect('/login')
  );

  const parseAmount = (body) => {
    const typed = String(body.amount ?? '').trim();
    return parseRands(typed);
  };

  router.get('/open', (request, response) => {
    if (currentOpenShift(db)) return response.redirect('/shift/close');

    return response.render('shift/open', { error: null, t });
  });

  router.post('/open', (request, response) => {
    if (currentOpenShift(db)) return response.redirect('/shift/close');

    const user = userFromRequest(db, request);
    let openingFloatCents;
    try {
      openingFloatCents = parseAmount(request.body);
    } catch {
      return response.status(400).render('shift/open', { error: t('shift.badAmount'), t });
    }

    try {
      openShift(db, { userId: user.id, openingFloatCents });
    } catch (error) {
      return response.status(400).render('shift/open', { error: error.message, t });
    }

    return response.redirect('/till');
  });

  // A cashier who can see what the drawer should hold can make the count
  // agree with it. They count blind; a manager sees the difference.
  const canSeeExpected = (request) => ['manager', 'owner'].includes(userFromRequest(db, request).role);

  const showClose = (request, response, { error = null, status = 200 }) => {
    const shift = currentOpenShift(db);
    if (!shift) return response.redirect('/shift/open');

    const expectedCents = expectedCash(db, {
      from: shift.opened_at,
      to: new Date().toISOString(),
      openingFloatCents: shift.opening_float_cents,
    });

    return response.status(status).render('shift/close', {
      shift,
      expectedCents,
      canSeeExpected: canSeeExpected(request),
      error,
      formatRands,
      t,
    });
  };

  router.get('/close', (request, response) => showClose(request, response, {}));

  router.post('/close', (request, response) => {
    if (!currentOpenShift(db)) return response.redirect('/shift/open');

    let countedCashCents;
    try {
      countedCashCents = parseAmount(request.body);
    } catch {
      return showClose(request, response, { error: t('shift.badAmount'), status: 400 });
    }

    let closed;
    try {
      closed = closeShift(db, { countedCashCents, userId: userFromRequest(db, request).id });
    } catch (error) {
      return showClose(request, response, { error: error.message, status: 400 });
    }

    return response.redirect(`/shift/${closed.id}`);
  });

  router.get('/:id', (request, response) => {
    const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(request.params.id);
    if (!shift || shift.closed_at == null) return response.status(404).send('Not found');

    return response.render('shift/result', { shift, canSeeExpected: canSeeExpected(request), formatRands, t });
  });

  return router;
}
