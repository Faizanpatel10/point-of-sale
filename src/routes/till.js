import express from 'express';
import { findByBarcode, searchByName, listTiles } from '../lib/products.js';
import { addLine, changeQty, changePrice, removeLine, cartTotal, cartItemCount, lineTotalFor } from '../lib/cart.js';
import { verifyManager, managerRefusal } from '../lib/users.js';
import { paymentsTotal, changeDue } from '../lib/payment.js';
import { completeSale } from '../lib/sales.js';
import { parseWeight } from '../lib/weight.js';
import { formatRands, parseRands, roundToFiveCents, sumCents } from '../lib/money.js';
import { getSession, userFromRequest } from '../lib/session.js';
import { findCustomerByName, wouldExceedLimit, isPhone } from '../lib/credit.js';
import { currentOpenShift } from '../lib/shifts.js';
import { findHeld, holdSale, listHeld, takeHeld } from '../lib/held.js';
import { recordAudit } from '../lib/audit.js';
import { t } from '../lib/strings.js';
import { formatWhen } from '../lib/when.js';
import { isRefusal } from '../lib/refusal.js';
const ADJUSTMENT_TYPES = ['ROUNDING', 'DISCOUNT', 'GIVEAWAY'];

// Express turns two fields of the same name into an array. A double tap, or
// Enter plus the button, would then fail `includes` and bounce back to an
// empty-looking till — the sale still on screen, nothing recorded.
function postedPayMethod(body) {
  const raw = body.method;
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  return String(value ?? '');
}

// Where a typed number stops being a counter price and starts being a barcode
// that missed. Shop prices are a few rands; the shortest barcode standard is
// EAN-8. Six keeps R99999 available as a price and still catches every scan.
const BARCODE_DIGITS = 6;

// A line with no catalogue row behind it, priced at the counter.
//
// The products and sale-line tables require a code in this column. This shop
// does not classify tax, so the line stores ZER and nothing shows it.
const OPEN_PRICE_ITEM = (priceCents) => ({
  id: null,
  name: 'Item',
  sell_by: 'EACH',
  vat_code: 'ZER',
  price_cents: priceCents,
});

// The whole sale in progress lives in memory and nowhere else until it
// completes. A cart is not money yet: an abandoned one should leave no trace,
// and a power cut mid-scan loses nothing that was ever owed.
//
// A held sale is different: someone is waiting. That one is written down, so
// restarting the till does not dump them.
export function tillRoutes(db, health) {
  const router = express.Router();
  let cart = [];
  let payments = [];
  let adjustments = [];
  let tenderedCents = 0;
  let lastSale = null;

  const adjustmentsTotal = () => sumCents(adjustments.map((adjustment) => adjustment.amount_cents));
  const remaining = () => cartTotal(cart) - paymentsTotal(payments) - adjustmentsTotal();
  // Taking goods off after part of the sale is paid would leave the customer
  // owed money back, and the next cash payment would go in negative.
  const wouldOverpay = (nextCart) => cartTotal(nextCart) < paymentsTotal(payments) + adjustmentsTotal();

  const userIdFrom = (request) => {
    const match = /(?:^|;\s*)sid=([0-9a-f]+)/.exec(request.headers.cookie ?? '');
    return match ? (getSession(match[1])?.userId ?? null) : null;
  };

  const resetSale = () => {
    cart = [];
    payments = [];
    adjustments = [];
    tenderedCents = 0;
  };

  // A write that fails must leave the sale as it was before this tap. Paying
  // then seeing a crash screen would dump the customer and hide the goods.
  const snapshotSale = () => ({
    cart: cart.slice(),
    payments: payments.slice(),
    adjustments: adjustments.slice(),
    tenderedCents,
  });

  const restoreSale = (snapshot) => {
    cart = snapshot.cart;
    payments = snapshot.payments;
    adjustments = snapshot.adjustments;
    tenderedCents = snapshot.tenderedCents;
  };

  const keepSale = (request, response, work) => {
    const snapshot = snapshotSale();
    try {
      return work();
    } catch (error) {
      restoreSale(snapshot);
      if (isRefusal(error, 'OVER_LIMIT')) {
        return showTill(request, response, { status: 400, error: t('till.overLimitAtSale') });
      }
      console.error(error);
      return showTill(request, response, { status: 500, error: t('till.couldNotSave') });
    }
  };

  // Runs after every payment and adjustment. The sale is recorded the moment
  // nothing is owed — completeSale enforces the balance again in the database
  // layer, so this cannot drift from that rule.
  const settleIfPaid = (userId, changeCents, cashTenderedCents = 0) => {
    if (cart.length === 0 || remaining() !== 0) return;

    const saleId = completeSale(db, { cart, payments, adjustments, userId });
    const { sale_number, datetime } = db
      .prepare('SELECT sale_number, datetime FROM sales WHERE id = ?')
      .get(saleId);
    const credit = payments.find((payment) => payment.method === 'CREDIT');
    lastSale = {
      saleId,
      number: sale_number,
      changeCents,
      cashTenderedCents,
      totalCents: cartTotal(cart),
      itemCount: cartItemCount(cart),
      datetime,
      when: formatWhen(datetime),
      lines: cart.map((line) => ({
        description: line.description,
        qty: line.qty,
        line_total_cents: line.line_total_cents,
      })),
      customerName: credit?.customer_name ?? null,
    };
    resetSale();
  };

  const findProduct = (id) =>
    db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);

  // The amount above which somebody with authority has to stand there. One
  // figure, so a discount and a price reduction of the same size are treated
  // the same way — they are the same money out of the till.
  const adjustmentThreshold = () =>
    db
      .prepare("SELECT CAST(value AS INTEGER) AS value FROM settings WHERE key = 'adjustment_threshold_cents'")
      .get().value;

  // Everything this cashier has taken off the sale without a manager: their
  // own adjustments and price cuts nobody signed for. Checked as one sum, so
  // the threshold cannot be stepped under in pieces.
  const takenOffAlone = (cartToCheck, userId) =>
    sumCents(adjustments.filter((adjustment) => adjustment.authorised_by === userId).map((adjustment) => adjustment.amount_cents)) +
    sumCents(
      cartToCheck
        .filter((line) => line.original_unit_price_cents != null && line.price_authorised_by == null)
        .map((line) => Math.max(0, lineTotalFor(line.sell_by, line.original_unit_price_cents, line.qty) - line.line_total_cents))
    );

  const showTill = (
    request,
    response,
    { search = '', status = 200, error = null, needManager = null, needCustomer = false, needCardConfirm = false, cardAmount = '', creditAmount = '', overLimit = false, newAccount = false, needShift = false, customerName = '' } = {}
  ) =>
    response.status(status).render('till/index', {
      cart,
      search,
      currentUser: userFromRequest(db, request),
      // Price overrides still ask for a manager on the till, in the line
      // being changed. Rounding asks on More, where that form now lives.
      needManager,
      // Shown after Credit is pressed without a name: the name and phone
      // appear beside the pay buttons instead of on screen all day.
      needCustomer,
      // Card waits for Yes: the machine can decline, and the sale must not
      // be written until the cashier has seen it go through.
      needCardConfirm,
      cardAmount,
      creditAmount,
      overLimit,
      newAccount,
      needShift,
      customerName,
      // The price screen is offered only to the owner. A link that always
      // refuses teaches the cashier to distrust the screen.
      isOwner: userFromRequest(db, request)?.role === 'owner',
      canReport: ['owner', 'manager'].includes(userFromRequest(db, request)?.role),
      // A retired product still owns its barcode, so a scan goes to quick-add.
      // Name search is how a cashier finds something to sell, and a deactivated
      // line must not appear there as if it can still be rung up.
      results: search === '' ? [] : searchByName(db, search).filter((product) => product.active === 1),
      tiles: listTiles(db),
      totalCents: cartTotal(cart),
      itemCount: lastSale && cart.length === 0 ? lastSale.itemCount : cartItemCount(cart),
      remainingCents: remaining(),
      exactCashCents: roundToFiveCents(remaining()),
      adjustments,
      tenderedCents,
      parked: listHeld(db),
      lastSale,
      healthOk: health().ok,
      error,
      formatRands,
      formatWhen,
      t,
    });

  // Cash taken with no shift open is in nobody's cash-up, so it could leave
  // the drawer with nothing to show it was ever there.
  const refuseNoShift = (request, response) =>
    showTill(request, response, { status: 400, error: t('till.noShift'), needShift: true });

  const showMore = (
    request,
    response,
    { status = 200, error = null, needManager = null } = {}
  ) =>
    response.status(status).render('till/more', {
      parked: listHeld(db),
      lastSale,
      remainingCents: remaining(),
      openShift: currentOpenShift(db),
      error,
      // A large round-down asks here, on More, rather than dumping manager
      // fields onto the busy till.
      needManager,
      formatRands,
      t,
    });

  // The till was the one screen left open to anyone who could reach the PC.
  // Ringing up is not harmless on its own: it builds the sale that the next
  // person to sign in then has their name recorded against.
  router.use((request, response, next) =>
    userFromRequest(db, request) ? next() : response.redirect('/login')
  );

  // Each signed-in user has their own sale, so a second cashier on this PC
  // cannot ring goods onto the first one's customer. Held sales live in the
  // database and stay open to whoever is serving.
  //
  // Every handler below must stay synchronous: an await would let another
  // user's request swap their sale in before this one is put back.
  const salesByUser = new Map();
  router.use((request, response, next) => {
    const userId = userIdFrom(request);
    ({ cart, payments, adjustments, tenderedCents, lastSale } =
      salesByUser.get(userId) ?? { cart: [], payments: [], adjustments: [], tenderedCents: 0, lastSale: null });
    try {
      return next();
    } finally {
      salesByUser.set(userId, { cart, payments, adjustments, tenderedCents, lastSale });
    }
  });

  router.get('/', (request, response) =>
    showTill(request, response, { search: String(request.query.q ?? '') })
  );

  // Everything the cashier reaches for occasionally, on one page behind one
  // labelled button. Keeping them on the till meant a screen of buttons that
  // are wrong to press during an ordinary sale.
  router.get('/more', (request, response) => showMore(request, response));

  // One box, three behaviours, decided by what was typed:
  //
  //   digits matching a barcode -> that product at its catalogue price
  //   digits matching nothing   -> an open-price Item line at that many rands
  //   anything else             -> a search by name
  //
  // The catalogue is asked first, so a product whose barcode happens to read
  // like a price is still rung up as the product.
  //
  // The open-price line is how most of this shop sells: weighed goods priced
  // at the counter and rung up as a rand amount.
  router.post('/enter', (request, response) => {
    const entry = String(request.body.entry ?? '').trim();
    if (entry === '') return response.redirect('/till');

    if (/^\d+$/.test(entry)) {
      const product = findByBarcode(db, entry);
      if (product) {
        cart = addLine(cart, product, 1);
        return response.redirect('/till');
      }

      // Long digits are a barcode that missed, not a price. Reading a scanned
      // EAN-13 as rands would ring up billions; the customer is holding a real
      // product, so the cashier goes and adds it.
      if (entry.length >= BARCODE_DIGITS) {
        return response.redirect(
          `/products/quick-add?barcode=${encodeURIComponent(entry)}&return=till`
        );
      }
    }

    // Whole rands from the keypad, or rands and cents when the counter scale
    // gives an exact figure. A barcode cannot contain a point, so this form
    // never needs the catalogue asked first.
    if (/^\d+(\.\d{1,2})?$/.test(entry)) {
      let cents;
      try {
        cents = parseRands(entry);
      } catch (error) {
        if (!isRefusal(error, 'BAD_AMOUNT')) throw error;
        return showTill(request, response, { status: 400, error: t('till.badAmount') });
      }
      // Zero is a mis-key, not a giveaway. Those go through the giveaway
      // button, which records a reason and who allowed it.
      if (cents > 0) cart = addLine(cart, OPEN_PRICE_ITEM(cents), 1);
      return response.redirect('/till');
    }

    return response.redirect(`/till?q=${encodeURIComponent(entry)}`);
  });

  // Adding by tile or from a search result.
  router.post('/add', (request, response) => {
    const product = findProduct(request.body.product_id);
    if (!product) return response.redirect('/till');

    if (product.sell_by === 'WEIGHT') {
      const typed = String(request.body.weight ?? '').trim();

      // Weighed goods cannot be added blind: the amount on the scale is part of
      // the price, so the till asks before the item joins the sale.
      if (typed === '') return response.redirect(`/till/weigh?product_id=${product.id}`);

      try {
        cart = addLine(cart, product, parseWeight(typed));
      } catch {
        // Refused rather than guessed. Treating an unreadable weight as zero
        // would sell the goods for nothing.
        return showTill(request, response, { status: 400, error: t('till.badWeight') });
      }

      return response.redirect('/till');
    }

    cart = addLine(cart, product, 1);
    return response.redirect('/till');
  });

  // Quantity is edited on the line rather than the product: an EACH line takes
  // units and a WEIGHT line takes grams, which is what the line already holds.
  router.post('/line/:index', (request, response) => {
    const index = Number.parseInt(request.params.index, 10);
    const typed = String(request.body.qty ?? '').trim();

    // Digits only, checked before parsing. parseInt reads "2.9" as 2 and would
    // quietly charge for two of something the cashier meant three of; grams
    // would round the same way. Six digits at most, so the line total stays an
    // exact integer. Anything else leaves the sale as it was.
    if (Number.isInteger(index) && /^\d{1,6}$/.test(typed)) {
      const qty = Number.parseInt(typed, 10);
      let next = changeQty(cart, index, qty);
      if (wouldOverpay(next)) return showTill(request, response, { status: 400, error: t('till.alreadyPaid') });
      // A manager signed for a cut at the quantity they saw, not for more.
      if (cart[index]?.original_unit_price_cents != null && qty > cart[index].qty) {
        next = next.map((line, position) => (position === index ? { ...line, price_authorised_by: null } : line));
        if (takenOffAlone(next, userIdFrom(request)) >= adjustmentThreshold()) {
          return showTill(request, response, { status: 400, error: t('till.qtyAfterCut') });
        }
      }
      // Fewer than were scanned is goods taken off, the same as the remove
      // button, and noted for the same reason.
      const before = cart[index];
      const userId = userIdFrom(request);
      if (before && qty < before.qty && userId !== null) {
        recordAudit(db, {
          userId,
          action: 'LINE_REMOVED',
          entity: 'cart',
          after: {
            description: before.description,
            qty: before.qty - qty,
            line_total_cents: before.line_total_cents - (qty === 0 ? 0 : next[index].line_total_cents),
          },
        });
      }
      cart = next;
    }

    return response.redirect('/till');
  });

  // Reprice one line for this sale. The catalogue keeps its price: changing
  // that is the owner's job, on the product screen.
  router.post('/line/:index/price', (request, response) => {
    const index = Number.parseInt(request.params.index, 10);
    const typed = String(request.body.price ?? '').trim();
    if (!Number.isInteger(index) || !cart[index] || typed === '') return response.redirect('/till');

    let priceCents;
    try {
      priceCents = parseRands(typed);
    } catch {
      // Unreadable leaves the line exactly as it was. Guessing here would sell
      // goods at a price nobody chose.
      return showTill(request, response, { status: 400, error: t('till.badAmount') });
    }
    if (priceCents <= 0) return showTill(request, response, { status: 400, error: t('till.badAmount') });

    const line = cart[index];
    try {
      lineTotalFor(line.sell_by, priceCents, line.qty);
      if (wouldOverpay(changePrice(cart, index, priceCents))) {
        return showTill(request, response, { status: 400, error: t('till.alreadyPaid') });
      }
    } catch (error) {
      // A heavy weighed line at an enormous price is past what can be priced
      // to the exact cent.
      if (!isRefusal(error, 'BAD_QTY')) throw error;
      return showTill(request, response, { status: 400, error: t('till.badAmount') });
    }
    // Measured against what the shelf said, not against the last override.
    // Otherwise the same reduction could be taken in small steps until it slid
    // under the threshold, and the whole control would be decorative.
    const shelfPrice = line.original_unit_price_cents ?? line.unit_price_cents;
    const reductionCents =
      lineTotalFor(line.sell_by, shelfPrice, line.qty) -
      lineTotalFor(line.sell_by, priceCents, line.qty);

    // Taking money off a line is the same money as a discount, so it answers
    // to the same threshold and the same signature. Putting a price up asks
    // nobody: the shop is not losing anything.
    const userId = userIdFrom(request);
    let next = changePrice(cart, index, priceCents).map((row, position) =>
      position === index ? { ...row, price_authorised_by: null } : row
    );
    if (reductionCents > 0 && takenOffAlone(next, userId) >= adjustmentThreshold()) {
      const managerId =
        userId === null ? null : verifyManager(db, request.body.manager_name, request.body.manager_pin);

      if (managerId === null) {
        return showTill(request, response, {
          status: 401,
          error: managerRefusal(request.body.manager_name, t('till.managerNeeded')),
          needManager: { type: 'PRICE', index, price: typed },
        });
      }
      next = next.map((row, position) => (position === index ? { ...row, price_authorised_by: managerId } : row));
    }

    cart = next;
    return response.redirect('/till');
  });

  // Taking goods off a sale after scanning is how a till is skimmed: scan,
  // take the cash, remove the line. The money never existed, so only the
  // audit log and the cash-up's who-did-what can show it happened.
  router.post('/line/:index/remove', (request, response) => {
    const index = Number.parseInt(request.params.index, 10);
    const line = Number.isInteger(index) ? cart[index] : undefined;
    const userId = userIdFrom(request);
    if (line && wouldOverpay(removeLine(cart, index))) {
      return showTill(request, response, { status: 400, error: t('till.alreadyPaid') });
    }
    if (line && userId !== null) {
      recordAudit(db, {
        userId,
        action: 'LINE_REMOVED',
        entity: 'cart',
        after: { description: line.description, qty: line.qty, line_total_cents: line.line_total_cents },
      });
    }
    if (Number.isInteger(index)) cart = removeLine(cart, index);

    return response.redirect('/till');
  });

  router.get('/weigh', (request, response) => {
    const product = findProduct(request.query.product_id);
    if (!product) return response.redirect('/till');

    return response.render('till/weigh', { product, formatRands, t });
  });

  // Where quick-add sends the cashier once the product exists. It adds the
  // item and immediately redirects, so the address bar is back on /till and a
  // refresh cannot add the same thing twice.
  router.get('/added', (request, response) => {
    const product = findByBarcode(db, String(request.query.barcode ?? ''));
    if (product) cart = addLine(cart, product, 1);

    return response.redirect('/till');
  });

  // Quick-cash note buttons are gone: the cashier types what was handed over.

  router.post('/pay', (request, response) => keepSale(request, response, () => {
    const userId = userIdFrom(request);
    // The sale records who sold and who authorised. No user, no sale.
    if (userId === null) return showTill(request, response, { status: 401, error: t('till.signInFirst') });
    if (cart.length === 0) return response.redirect('/till');
    if (!currentOpenShift(db)) return refuseNoShift(request, response);

    const method = postedPayMethod(request.body);
    if (!['CASH', 'CARD', 'EFT', 'CREDIT'].includes(method)) return response.redirect('/till');

    if (method === 'CREDIT') {
      const customerName = String(request.body.customer_name ?? '').trim();
      // Credit written against nobody is money the shop can never collect, so
      // the till asks for the name in place rather than refusing outright.
      if (customerName === '') {
        return showTill(request, response, {
          status: 400,
          error: t('till.customerNeeded'),
          needCustomer: true,
          creditAmount: String(request.body.amount || request.body.credit_amount || '').trim(),
        });
      }

      const typedAmount = String(request.body.amount || request.body.credit_amount || '').trim();
      const customerPhone = String(request.body.customer_phone ?? '').trim() || null;
      if (customerPhone !== null && !isPhone(customerPhone)) {
        return showTill(request, response, {
          status: 400,
          error: t('credit.badPhone'),
          needCustomer: true,
          creditAmount: typedAmount,
        });
      }
      let amountCents;
      try {
        amountCents = typedAmount === '' ? remaining() : parseRands(typedAmount);
      } catch {
        return showTill(request, response, {
          status: 400,
          error: t('till.badAmount'),
          needCustomer: true,
          creditAmount: typedAmount,
        });
      }
      if (amountCents <= 0 || amountCents > remaining()) {
        return showTill(request, response, {
          status: 400,
          error: t('till.overRemaining'),
          needCustomer: true,
          creditAmount: typedAmount,
        });
      }

      // Over the limit is the owner's call, not the cashier's: a manager has
      // to stand at the till and enter their own PIN, and the sale records it.
      let overLimitBy = null;
      const existing = findCustomerByName(db, customerName);
      const alreadyOnThisSale = sumCents(
        payments
          .filter((payment) => payment.method === 'CREDIT' && payment.customer_name.toLowerCase() === customerName.toLowerCase())
          .map((payment) => payment.amount_cents)
      );
      // A name not in the book has no limit to check against, so a slight
      // misspelling would be credit with no ceiling. A manager opens it.
      const newAccount = !existing;
      if (newAccount || wouldExceedLimit(db, existing.id, alreadyOnThisSale + amountCents)) {
        const managerTyped = String(request.body.manager_name ?? '').trim() !== '';
        overLimitBy = managerTyped ? verifyManager(db, request.body.manager_name, request.body.manager_pin) : null;
        if (overLimitBy === null) {
          return showTill(request, response, {
            status: managerTyped ? 401 : 400,
            error: managerTyped
              ? managerRefusal(request.body.manager_name, t(newAccount ? 'till.newAccountManagerWrong' : 'till.overLimitManagerWrong'))
              : t(newAccount ? 'till.newAccount' : 'till.overLimit'),
            needCustomer: true,
            creditAmount: typedAmount,
            overLimit: true,
            newAccount,
            customerName,
          });
        }
      }

      // The name travels with the payment and is resolved to a customer when
      // the sale completes, so an abandoned cart leaves no page in the book.
      payments.push({
        method: 'CREDIT',
        amount_cents: amountCents,
        customer_name: customerName,
        customer_phone: customerPhone,
        over_limit_by: newAccount ? null : overLimitBy,
        new_account_by: newAccount ? overLimitBy : null,
      });
      settleIfPaid(userId, 0);
      return response.redirect('/till');
    }

    if (method === 'CASH') {
      // They have to type what was handed over. Blank used to mean "exact",
      // which completed a sale when nobody had counted the notes.
      const typedTender = String(request.body.amount ?? '').trim();
      if (typedTender === '') {
        return showTill(request, response, { status: 400, error: t('till.amountNeeded') });
      }
      let typedCents;
      try {
        typedCents = parseRands(typedTender);
      } catch {
        return showTill(request, response, { status: 400, error: t('till.badAmount') });
      }
      // A positive whole number of cents. parseRands already refuses a sign
      // and a third decimal; zero would tender nothing while looking like a
      // deliberate amount.
      if (!Number.isInteger(typedCents) || typedCents <= 0) {
        return showTill(request, response, { status: 400, error: t('till.badAmount') });
      }
      const tendered = typedCents;

      const due = remaining();
      const roundedDue = roundToFiveCents(due);

      if (tendered >= roundedDue) {
        // Cash closes the sale, so the cash amount rounds to the nearest 5c
        // and the difference is recorded as its own line — the drawer then
        // reconciles to the cent at cash-up.
        // Nothing is handed over for the last 1c or 2c: the rounding line
        // alone closes it, and the database refuses a payment of nothing.
        if (roundedDue > 0) payments.push({ method: 'CASH', amount_cents: roundedDue });
        if (due !== roundedDue) {
          adjustments.push({
            type: 'ROUNDING',
            amount_cents: due - roundedDue,
            reason: 'Cash rounded to the nearest 5c',
            authorised_by: userId,
          });
        }
        const changeCents = changeDue(tendered, roundedDue);
        tenderedCents = 0;
        settleIfPaid(userId, changeCents, tendered);
      } else {
        // A part payment toward a split, recorded exactly as handed over.
        // Only the amount that closes a sale rounds to the nearest 5c.
        payments.push({ method: 'CASH', amount_cents: tendered });
        tenderedCents = 0;
      }

      return response.redirect('/till');
    }

    // Card and EFT stay exact to the cent: no coins are involved. A blank
    // amount means the whole remaining balance.
    const typed = String(request.body.amount || request.body.card_amount || '').trim();
    let amountCents;
    try {
      amountCents = typed === '' ? remaining() : parseRands(typed);
    } catch {
      return showTill(request, response, { status: 400, error: t('till.badAmount') });
    }
    if (amountCents <= 0 || amountCents > remaining()) {
      return showTill(request, response, { status: 400, error: t('till.overRemaining') });
    }

    if (method === 'CARD' && request.body.card_ok !== '1') {
      return showTill(request, response, {
        status: 400,
        needCardConfirm: true,
        cardAmount: typed,
      });
    }

    payments.push({ method, amount_cents: amountCents });
    settleIfPaid(userId, 0);
    return response.redirect('/till');
  }));

  router.post('/adjust', (request, response) => keepSale(request, response, () => {
    const userId = userIdFrom(request);
    if (userId === null) return showTill(request, response, { status: 401, error: t('till.signInFirst') });
    if (cart.length === 0) return response.redirect('/till');
    if (!currentOpenShift(db)) return refuseNoShift(request, response);

    const { type } = request.body;
    if (!ADJUSTMENT_TYPES.includes(type)) return response.redirect('/till');

    // Rounding is self-explanatory in the record; a discount or giveaway
    // without a reason is the kind of hole stock leaks through.
    const reason = String(request.body.reason ?? '').trim();
    if (type !== 'ROUNDING' && reason === '') {
      return showTill(request, response, { status: 400, error: t('till.reasonNeeded') });
    }

    let amountCents;
    try {
      amountCents = parseRands(String(request.body.amount ?? '').trim());
    } catch {
      return showTill(request, response, { status: 400, error: t('till.badAmount') });
    }
    if (amountCents <= 0 || amountCents > remaining()) {
      return showTill(request, response, { status: 400, error: t('till.overRemaining') });
    }

    // At or over the threshold, someone with the authority has to stand there
    // and put in their PIN — and the record then names them, not the cashier.
    let authorisedBy = userId;
    if (takenOffAlone(cart, userId) + amountCents >= adjustmentThreshold()) {
      // The one manager check, shared with the price override and the void, so
      // the three cannot drift apart on who counts as authority.
      const managerId = verifyManager(db, request.body.manager_name, request.body.manager_pin);
      if (managerId === null) {
        const needManager = { type, amount: String(request.body.amount ?? '').trim() };
        const error = managerRefusal(request.body.manager_name, t('till.managerNeeded'));
        // Rounding lives on More. Asking for the PIN on the till would put
        // manager fields back on the busy screen we just cleared.
        if (type === 'ROUNDING') {
          return showMore(request, response, { status: 401, error, needManager });
        }
        return showTill(request, response, { status: 401, error, needManager });
      }
      authorisedBy = managerId;
    }

    adjustments.push({ type, amount_cents: amountCents, reason: reason || null, authorised_by: authorisedBy });
    settleIfPaid(userId, 0);
    return response.redirect('/till');
  }));

  // No sale was ever written, so voiding is forgetting the cart, with a note
  // in the audit log for the same reason as taking a line off.
  router.post('/void', (request, response) => {
    const userId = userIdFrom(request);
    if (cart.length > 0 && userId !== null) {
      recordAudit(db, {
        userId,
        action: 'SALE_CLEARED',
        entity: 'cart',
        after: { lines: cart.length, total_cents: cartTotal(cart) },
      });
    }
    resetSale();
    lastSale = null;
    return response.redirect('/till');
  });

  // The change is still on screen so the cashier can count it out. This puts
  // the till back to empty for the next person; the sale is already recorded.
  router.post('/next', (request, response) => {
    lastSale = null;
    return response.redirect('/till');
  });

  router.post('/hold', (request, response) => keepSale(request, response, () => {
    if (cart.length > 0) {
      holdSale(db, {
        cart,
        payments,
        adjustments,
        tenderedCents,
        userId: userIdFrom(request),
      });
      resetSale();
    }

    return response.redirect('/till');
  }));

  router.post('/recall/:id', (request, response) => {
    const id = Number.parseInt(request.params.id, 10);
    const held = findHeld(db, id);
    if (!held) return response.redirect('/till');
    if (held.damaged) {
      return showTill(request, response, { status: 400, error: `${t('till.heldDamagedPrefix')} ${held.id} ${t('till.heldDamaged')}` });
    }

    // Recalling onto a live sale would silently merge two customers' goods.
    if (cart.length > 0 || payments.length > 0 || adjustments.length > 0) {
      return showTill(request, response, { status: 400, error: t('till.holdFirst') });
    }

    const taken = takeHeld(db, id);
    ({ cart, payments, adjustments, tenderedCents } = taken);
    return response.redirect('/till');
  });

  return router;
}
