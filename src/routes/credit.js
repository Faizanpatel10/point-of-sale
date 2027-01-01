import express from 'express';
import {
  listCustomers,
  customerLedger,
  customerBalance,
  findCustomer,
  recordPayment,
  findOrCreateCustomer,
  setCustomerDetails,
  deactivateCustomer,
  recordCharge,
  wouldExceedLimit,
  creditAgeing,
  statementLines,
} from '../lib/credit.js';
import { getSettings } from '../lib/settings.js';
import { formatRands, parseRands, sumCents } from '../lib/money.js';
import { userFromRequest } from '../lib/session.js';
import { t } from '../lib/strings.js';
import { isRefusal } from '../lib/refusal.js';
import { shopDate, shopTime, shopToday, formatWhen } from '../lib/when.js';
import { recordAudit } from '../lib/audit.js';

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

  const canManage = (user) => user.role === 'owner' || user.role === 'manager';

  // Adding to a debt by hand, setting how much someone may owe, or removing a
  // page from the book changes what the shop is owed without a sale behind it,
  // so not a cashier.
  const refuseCashier = (response) =>
    response.status(403).render('settings/denied', {
      t,
      title: t('credit.title'),
      message: t('credit.denied'),
    });

  const managerOr = (request, response) => {
    const user = signedInOr(request, response);
    if (!user) return null;
    if (!canManage(user)) {
      refuseCashier(response);
      return null;
    }
    return user;
  };

  // Writing up the paper book means entering last month's lines with last
  // month's dates, or the ageing calls every old debt new. Only a manager may,
  // and each one goes in the audit log with the date they gave.
  const paperDate = (request, user) => {
    const raw = String(request.body.date ?? '').trim();
    if (raw === '' || raw === shopToday()) return { now: undefined };
    if (!canManage(user)) return { forbidden: true };

    const now = new Date(`${raw}T12:00:00+02:00`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(now.getTime()) || shopDate(now.toISOString()) !== raw) {
      return { error: t('credit.badDate') };
    }
    if (raw > shopToday()) return { error: t('credit.futureDate') };
    return { now, date: raw };
  };

  const recordWithDate = (record, { customer, user, type, amountCents, when }) =>
    db.transaction(() => {
      record(db, { customerId: customer.id, amountCents, userId: user.id, now: when.now });
      if (when.date) {
        recordAudit(db, {
          userId: user.id,
          action: 'CREDIT_BACKDATED',
          entity: 'customer',
          entityId: customer.id,
          after: { name: customer.name, type, amount_cents: amountCents, date: when.date },
        });
      }
    })();

  const showCustomer = (response, { customer, user, error = null, status = 200, receivedCents = null, chargedCents = null }) =>
    response.status(status).render('credit/customer', {
      customer,
      canManage: canManage(user),
      balanceCents: customerBalance(db, customer.id),
      entries: customerLedger(db, customer.id),
      receivedCents,
      chargedCents,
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
    const customers = (
      search === '' ? everyone : everyone.filter((customer) => customer.name.toLowerCase().includes(search))
    ).map((customer) => ({ ...customer, ageing: creditAgeing(db, customer.id) }));
    const ageingTotals = { days0to7: 0, days8to30: 0, days31to60: 0, over60: 0 };
    for (const customer of customers) {
      for (const bucket of Object.keys(ageingTotals)) ageingTotals[bucket] += customer.ageing[bucket];
    }

    return response.render('credit/index', {
      customers,
      ageingTotals,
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
    const user = signedInOr(request, response);
    if (!user) return undefined;

    return response.render('credit/new', {
      error: null,
      name: '',
      phone: '',
      address: '',
      creditLimit: '',
      canManage: canManage(user),
      t,
    });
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
    if (limitRaw !== '' && !canManage(user)) return refuseCashier(response);

    const showForm = (status, error) =>
      response.status(status).render('credit/new', {
        error,
        name,
        phone,
        address,
        creditLimit: limitRaw,
        canManage: canManage(user),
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

    // The till may open a name it already knows. This form is how a second
    // page for the same person gets started, so an active name stops here.
    const taken = db.prepare('SELECT id FROM customers WHERE name = ? AND active = 1').get(name);
    if (taken) return showForm(400, t('credit.nameTaken'));

    let customerId;
    try {
      // Opened by a cashier, the account gives no credit until a manager sets
      // a limit: a blank limit would otherwise be credit with no ceiling.
      customerId = findOrCreateCustomer(db, {
        name,
        phone,
        address,
        creditLimitCents: canManage(user) ? creditLimitCents : 0,
      });
    } catch (error) {
      if (isRefusal(error, 'BAD_PHONE')) return showForm(400, t('credit.badPhone'));
      if (!isRefusal(error, 'NAME_NEEDED')) throw error;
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
    const user = signedInOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    const receivedRaw = String(request.query.received ?? '');
    const receivedCents = /^\d+$/.test(receivedRaw) ? Number.parseInt(receivedRaw, 10) : null;
    const chargedRaw = String(request.query.charged ?? '');
    const chargedCents = /^\d+$/.test(chargedRaw) ? Number.parseInt(chargedRaw, 10) : null;

    return showCustomer(response, { customer, user, receivedCents, chargedCents });
  });

  router.get('/:id/statement', (request, response) => {
    if (!signedInOr(request, response)) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    return response.render('credit/statement', {
      customer,
      shop: getSettings(db),
      lines: statementLines(db, customer.id),
      balanceCents: customerBalance(db, customer.id),
      ageing: creditAgeing(db, customer.id),
      printedOn: shopToday(),
      formatRands,
      shopDate,
      t,
    });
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
      return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
    }
    // A payment of nothing would be a line in the book that means nothing, and
    // a negative one is a charge wearing the wrong name.
    if (amountCents <= 0) {
      return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
    }

    const owedCents = customerBalance(db, customer.id);
    if (amountCents > owedCents) {
      return showCustomer(response, { customer, user, error: t('credit.overPaid'), status: 400 });
    }

    const when = paperDate(request, user);
    if (when.forbidden) return refuseCashier(response);
    if (when.error) return showCustomer(response, { customer, user, error: when.error, status: 400 });

    recordWithDate(recordPayment, { customer, user, type: 'PAYMENT', amountCents, when });

    return response.redirect(`/credit/${customer.id}?received=${amountCents}`);
  });

  router.post('/:id/charge', (request, response) => {
    const user = managerOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    let amountCents;
    try {
      amountCents = parseRands(String(request.body.amount ?? '').trim());
    } catch {
      return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
    }
    if (amountCents <= 0) {
      return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
    }

    if (wouldExceedLimit(db, customer.id, amountCents)) {
      return showCustomer(response, { customer, user, error: t('till.overLimit'), status: 400 });
    }

    const when = paperDate(request, user);
    if (when.error) return showCustomer(response, { customer, user, error: when.error, status: 400 });

    recordWithDate(recordCharge, { customer, user, type: 'CHARGE', amountCents, when });

    return response.redirect(`/credit/${customer.id}?charged=${amountCents}`);
  });

  router.post('/:id/limit', (request, response) => {
    const user = managerOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    const limitRaw = String(request.body.credit_limit ?? '').trim();
    let creditLimitCents = null;
    if (limitRaw !== '') {
      try {
        creditLimitCents = parseRands(limitRaw);
      } catch {
        return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
      }
      if (creditLimitCents <= 0) {
        return showCustomer(response, { customer, user, error: t('credit.badAmount'), status: 400 });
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

  router.post('/:id/details', (request, response) => {
    const user = signedInOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    const name = String(request.body.name ?? '').trim();
    const phone = String(request.body.phone ?? '').trim() || null;
    const address = String(request.body.address ?? '').trim() || null;
    // A new name moves a page of debt onto somebody else, so not a cashier.
    if (name !== customer.name && !canManage(user)) return refuseCashier(response);

    try {
      setCustomerDetails(db, customer.id, {
        name,
        phone,
        address,
        creditLimitCents: customer.credit_limit_cents,
        userId: user.id,
      });
    } catch (err) {
      if (isRefusal(err, 'BAD_PHONE')) {
        return showCustomer(response, { customer, user, error: t('credit.badPhone'), status: 400 });
      }
      if (!isRefusal(err, 'NAME_TAKEN') && !isRefusal(err, 'NAME_NEEDED')) throw err;
      const error = isRefusal(err, 'NAME_TAKEN') ? t('credit.nameTaken') : t('credit.nameNeeded');
      return showCustomer(response, { customer, user, error, status: 400 });
    }

    return response.redirect(`/credit/${customer.id}`);
  });

  router.post('/:id/delete', (request, response) => {
    const user = managerOr(request, response);
    if (!user) return undefined;

    const customer = findCustomer(db, request.params.id);
    if (!customer) return response.status(404).send('Not found');

    if (String(request.body.confirm ?? '') !== '1') {
      return showCustomer(response, { customer, user, error: t('credit.deleteConfirmNeeded'), status: 400 });
    }

    try {
      deactivateCustomer(db, customer.id);
    } catch (error) {
      if (!isRefusal(error, 'STILL_OWES')) throw error;
      return showCustomer(response, { customer, user, error: t('credit.cannotDeleteOwes'), status: 400 });
    }

    return response.redirect('/credit');
  });

  return router;
}
