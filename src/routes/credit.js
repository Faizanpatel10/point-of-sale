import express from 'express';
import {
  listCustomers,
  customerLedger,
  customerBalance,
  findCustomer,
  recordPayment,
  findOrCreateCustomer,
  setCustomerDetails,
} from '../lib/credit.js';
import { formatRands, parseRands, sumCents } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { shopDate, shopTime, formatWhen } from '../lib/when.js';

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

  const showCustomer = (response, { customer, error = null, status = 200, receivedCents = null }) =>
    response.status(status).render('credit/customer', {
      customer,
      balanceCents: customerBalance(db, customer.id),
      entries: customerLedger(db, customer.id),
      receivedCents,
      error,
      formatRands,
      shopDate,
      shopTime,
      formatWhen,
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
      shopDate,
      shopTime,
      t,
    });
  });

  // Registered before /:id so "new" is never read as a customer id.
  router.get('/new', (request, response) => {
    if (!signedInOr(request, response)) return undefined;

    return response.render('credit/new', { error: null, name: '', phone: '', address: '', creditLimit: '', t });
  });

  // Adding somebody before they buy anything: the owner writing up the book,
  // or a customer opening an account at the counter.
  router.post('/', (request, response) => {
    const user = signedInOr(request, response);
    if (!user) return undefined;

    const name = String(request.body.name ?? '').trim();
    const phone = String(request.body.phone ?? '').trim();
    const address = String(request.body.address ?? '').trim();
    const limitRaw = String(request.body.credit_limit ?? '').trim();

    const showForm = (status, error) =>
      response.status(status).render('credit/new', {
        error,
        name,
        phone,
        address,
        creditLimit: limitRaw,
        t,
      });

    let creditLimitCents = null;
    if (limitRaw !== '') {
      try {
        creditLimitCents = parseRands(limitRaw);
      } catch {
        return showForm(400, t('credit.badAmount'));
      }
      if (creditLimitCents <= 0) {
        return showForm(400, t('credit.badAmount'));
      }
    }

    let customerId;
    try {
      // The same call the till uses, so a name already in the book opens that
      // page instead of starting a second one for the same person.
      customerId = findOrCreateCustomer(db, { name, phone, address, creditLimitCents });
    } catch {
      return showForm(400, t('credit.nameNeeded'));
    }

    // A blank on this form never wipes a phone, address or limit already
    // written down. Typing a new limit replaces the old one.
    const row = findCustomer(db, customerId);
    setCustomerDetails(db, customerId, {
      phone: phone || row.phone,
      address: address || row.address,
      creditLimitCents: limitRaw === '' ? row.credit_limit_cents : creditLimitCents,
      userId: user.id,
    });

    return response.redirect(`/credit/${customerId}`);
  });

  router.get('/:id', (request, response) => {
    if (!signedInOr(request, response)) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    const receivedRaw = String(request.query.received ?? '');
    const receivedCents = /^\d+$/.test(receivedRaw) ? Number.parseInt(receivedRaw, 10) : null;

    return showCustomer(response, { customer, receivedCents });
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

    const owedCents = customerBalance(db, customer.id);
    if (amountCents > owedCents) {
      return showCustomer(response, { customer, error: t('credit.overPaid'), status: 400 });
    }

    recordPayment(db, { customerId: customer.id, amountCents, userId: user.id });

    return response.redirect(`/credit/${customer.id}?received=${amountCents}`);
  });

  router.post('/:id/limit', (request, response) => {
    const user = signedInOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    const limitRaw = String(request.body.credit_limit ?? '').trim();
    let creditLimitCents = null;
    if (limitRaw !== '') {
      try {
        creditLimitCents = parseRands(limitRaw);
      } catch {
        return showCustomer(response, { customer, error: t('credit.badAmount'), status: 400 });
      }
      if (creditLimitCents <= 0) {
        return showCustomer(response, { customer, error: t('credit.badAmount'), status: 400 });
      }
    }

    setCustomerDetails(db, customer.id, {
      phone: customer.phone,
      address: customer.address,
      creditLimitCents,
      userId: user.id,
    });

    return response.redirect(`/credit/${customer.id}`);
  });

  return router;
}
