import express from 'express';
import { dailyReport, periodReport, priceHistoryReport } from '../lib/report.js';
import { formatMarginPct } from '../lib/purchases.js';
import { formatStockQty } from '../lib/stock.js';
import { shopToday, shopDayBounds, shopDate, formatWhen } from '../lib/when.js';
import { formatRands } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

function daysAgo(days) {
  const now = new Date();
  return shopDate(new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString());
}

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

  router.get('/period', (request, response) => {
    if (!reporterOr(request, response)) return undefined;

    const range = Number(request.query.range);
    const today = shopToday();
    const defaultSpan = range === 30 ? 29 : 6;
    const fromDate = String(request.query.from ?? '').trim() || daysAgo(defaultSpan);
    const toDate = String(request.query.to ?? '').trim() || today;

    try {
      const report = periodReport(db, { fromDate, toDate });
      return response.render('reports/period', {
        report,
        fromDate,
        toDate,
        activeRange: range === 30 ? 30 : 7,
        error: null,
        formatRands,
        formatMarginPct,
        formatStockQty,
        t,
      });
    } catch {
      return response.status(400).render('reports/period', {
        report: null,
        fromDate,
        toDate,
        activeRange: range === 30 ? 30 : 7,
        error: t('reports.badDate'),
        formatRands,
        formatMarginPct,
        formatStockQty,
        t,
      });
    }
  });

  router.get('/prices', (request, response) => {
    if (!reporterOr(request, response)) return undefined;

    return response.render('reports/prices', {
      changes: priceHistoryReport(db),
      formatRands,
      formatWhen,
      t,
    });
  });

  return router;
}
