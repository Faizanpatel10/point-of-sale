import express from 'express';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { formatWhen } from '../lib/when.js';

export function checksRoutes(db, health) {
  const router = express.Router();

  router.use((request, response, next) =>
    userFromRequest(db, request) ? next() : response.redirect('/login')
  );

  router.get('/', (request, response) => response.render('checks', { health: health(), formatWhen, t }));

  return router;
}
