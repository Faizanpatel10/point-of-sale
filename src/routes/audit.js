import express from 'express';
import { listAudit } from '../lib/audit.js';
import { formatRands } from '../lib/money.js';
import { formatWhen } from '../lib/when.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

export function auditRoutes(db) {
  const router = express.Router();

  const readerOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'owner' && user.role !== 'manager') {
      response.status(403).render('settings/denied', {
        t,
        title: t('audit.title'),
        message: t('audit.denied'),
      });
      return null;
    }
    return user;
  };

  router.get('/', (request, response) => {
    if (!readerOr(request, response)) return undefined;

    return response.render('audit/index', {
      entries: listAudit(db),
      formatRands,
      formatWhen,
      t,
    });
  });

  return router;
}
