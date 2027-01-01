import { createHash } from 'node:crypto';
import { tokenFromRequest } from './session.js';

// The same form arriving twice from the same person within a moment is one
// action, not two: a slow screen tapped again, a browser retry, a second tab.
// The first is done as normal. The second is not run; it is answered with the
// page the first one sent the browser to, so whichever answer the person ends
// up looking at, it is the success page.
//
// Only a request that was answered with a redirect is remembered, so a refused
// one (wrong PIN, bad amount) can be tried again straight away. The till's cart
// forms are left out: scanning the same item twice is normal, and a sale is
// protected by its own cart. So are opening and closing the till, which the
// shift itself refuses to do twice. Paying is included, because a part payment tapped
// twice would otherwise be taken twice.
export const DUPLICATE_WINDOW_MS = 3000;

const NEVER = ['/till/enter', '/till/add', '/till/line', '/till/adjust', '/till/hold', '/till/recall', '/till/next', '/till/void', '/shift/open', '/shift/close', '/login', '/logout', '/setup'];

const guarded = (path) => !NEVER.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

export function duplicatePosts(db, { windowMs = DUPLICATE_WINDOW_MS, now = () => Date.now() } = {}) {
  const answered = new Map();

  return (request, response, next) => {
    const token = tokenFromRequest(request);
    if (request.method !== 'POST' || !token || !guarded(request.path)) return next();

    const moment = now();
    for (const [key, entry] of answered) {
      if (moment > entry.until) answered.delete(key);
    }

    // A payment is the same payment only for the same sale. A part payment
    // tapped twice arrives while the sale count is unchanged; the same cash
    // paid for the next customer's sale arrives with it one higher.
    const sales = request.path === '/till/pay' ? db.prepare('SELECT COUNT(*) AS n FROM sales').get().n : null;

    // Hashed, so the memory never holds a PIN typed into the form.
    const key = createHash('sha256')
      .update(JSON.stringify([token, request.originalUrl, request.body, sales]))
      .digest('hex');

    const earlier = answered.get(key);
    if (earlier) return response.redirect(earlier.location);

    const redirect = response.redirect.bind(response);
    response.redirect = (...args) => {
      answered.set(key, { until: moment + windowMs, location: typeof args[0] === 'number' ? args[1] : args[0] });
      return redirect(...args);
    };
    return next();
  };
}
