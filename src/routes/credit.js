import express from 'express';
import {
  listCustomers,
  customerLedger,
  customerBalance,
  findCustomer,
  recordPayment,
} from '../lib/credit.js';
import { formatRands, parseRands, sumCents } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';

// The credit book, on screen. Balances and phone numbers are customers'
// personal information, so this is for someone signed in — but any of them,
// because a cashier in a queue needs to answer "how much do I owe?" without
// fetching the owner.
export function creditRoutes(db) {
  const router = express.Router();

  const signedInOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    return user;
  };

  const showCustomer = (response, { customer, error = null, status = 200 }) =>
    response.status(status).render('credit/customer', {
      customer,
      balanceCents: customerBalance(db, customer.id),
      entries: customerLedger(db, customer.id),
      error,
      formatRands,
      t,
    });

  router.get('/', (request, response) => {
    if (!signedInOr(request, response)) return undefined;

    const search = String(request.query.q ?? '').trim().toLowerCase();
    const everyone = listCustomers(db);
    // Filtered here rather than in SQL: the book is small enough that one
    // query and a filter beats a second query shape to maintain.
    const customers = search === ''
      ? everyone
      : everyone.filter((customer) => customer.name.toLowerCase().includes(search));

    return response.render('credit/index', {
      customers,
      search: String(request.query.q ?? '').trim(),
      // What the shop is owed altogether: the number the owner opens this for.
      totalOwedCents: sumCents(everyone.map((customer) => Math.max(customer.balance_cents, 0))),
      formatRands,
      t,
    });
  });

  router.get('/:id', (request, response) => {
    if (!signedInOr(request, response)) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    return showCustomer(response, { customer });
  });

  router.post('/:id/payment', (request, response) => {
    const user = signedInOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    let amountCents;
    try {
      amountCents = parseRands(String(request.body.amount ?? '').trim());
    } catch {
      return showCustomer(response, { customer, error: t('credit.badAmount'), status: 400 });
    }
    // A payment of nothing would be a line in the book that means nothing, and
    // a negative one is a charge wearing the wrong name.
    if (amountCents <= 0) {
      return showCustomer(response, { customer, error: t('credit.badAmount'), status: 400 });
    }

    recordPayment(db, { customerId: customer.id, amountCents, userId: user.id });

    return response.redirect(`/credit/${customer.id}`);
  });

  return router;
}
