import express from 'express';
import { dailyReport } from '../lib/report.js';
import { shopToday, shopDayBounds } from '../lib/when.js';
import { formatRands } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

export function reportRoutes(db) {
  const router = express.Router();

  const reporterOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'owner' && user.role !== 'manager') {
      response.status(403).render('settings/denied', {
        t,
        title: t('reports.title'),
        message: t('reports.denied'),
      });
      return null;
    }
    return user;
  };

  router.get('/', (request, response) => {
    if (!reporterOr(request, response)) return undefined;

    const date = String(request.query.date ?? shopToday()).trim() || shopToday();
    try {
      shopDayBounds(date);
    } catch {
      return response.status(400).render('reports/daily', {
        report: null,
        date,
        error: t('reports.badDate'),
        formatRands,
        t,
      });
    }

    return response.render('reports/daily', {
      report: dailyReport(db, date),
      date,
      error: null,
      formatRands,
      t,
    });
  });

  return router;
}
