import 'dotenv/config';
import express from 'express';
import { openDatabase } from './lib/db.js';
import { startBackupSchedule, sealingPassphrase, migrateWithBackup } from './lib/backup.js';
import { NOBODY, verifyPin } from './lib/pin.js';
import { findUserByName } from './lib/users.js';
import { createSession, destroySession, tokenFromRequest, userFromRequest } from './lib/session.js';
import { currentOpenShift } from './lib/shifts.js';
import { getSettings } from './lib/settings.js';
import {
  isLocked,
  recordFailure,
  clearFailures,
  resetLoginThrottle,
} from './lib/login-throttle.js';
import { productRoutes } from './routes/products.js';
import { tillRoutes } from './routes/till.js';
import { salesRoutes } from './routes/sales.js';
import { settingsRoutes } from './routes/settings.js';
import { pricesRoutes } from './routes/prices.js';
import { creditRoutes } from './routes/credit.js';
import { shiftRoutes } from './routes/shift.js';
import { stockRoutes } from './routes/stock.js';
import { purchasesRoutes } from './routes/purchases.js';
import { reportRoutes } from './routes/report.js';
import { auditRoutes } from './routes/audit.js';
import { userRoutes, accountRoutes } from './routes/users.js';
import { checksRoutes } from './routes/checks.js';
import { backupRoutes } from './routes/backup.js';
import { setupRoutes } from './routes/setup.js';
import { healthChecks } from './lib/health.js';
import { t, LANGUAGES, normalizeLanguage, detectBrowserLanguage, translator } from './lib/strings.js';
import { formatRands } from './lib/money.js';
import { formatWhen, shopDate, shopTime } from './lib/when.js';
import { listenLoopback } from './lib/listen.js';
import { afterTillBind } from './lib/open-browser.js';
import { duplicatePosts, DUPLICATE_WINDOW_MS } from './lib/duplicate-posts.js';

const LOCAL_HOSTNAMES = ['127.0.0.1', 'localhost'];
const MAX_FIELD_LENGTH = 1000;

// Nothing is loaded from anywhere but this PC, and no view uses inline
// scripts or styles.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp(db, { backupDir = 'backups', dataDir = '.', envPath = '.env', duplicateWindowMs = DUPLICATE_WINDOW_MS } = {}) {
  // Each test boots a fresh app; the attempt count must not leak between them.
  // In the shop there is one createApp call for the life of the process.
  resetLoginThrottle();

  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.locals.t = t;
  app.locals.formatRands = formatRands;
  app.locals.formatWhen = formatWhen;
  app.locals.shopDate = shopDate;
  app.locals.shopTime = shopTime;
  // A pasted catalogue of a few hundred lines is larger than Express's
  // default 100kb body, and the till never posts anything that size.
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Every screen reads fields as text. Express 5 leaves the body undefined for
  // anything that is not a form, and makes a field posted twice an array.
  // Only the catalogue import is allowed to be long.
  app.use((request, response, next) => {
    request.body ??= {};
    for (const [key, value] of Object.entries(request.body)) {
      if (Array.isArray(value)) request.body[key] = value[value.length - 1];
      if (key !== 'csv' && String(request.body[key]).length > MAX_FIELD_LENGTH) {
        return response.status(400).type('text').send(t('security.fieldTooLong'));
      }
    }
    return next();
  });

  // Loopback binding keeps other machines out, but a web page open on this PC
  // can still reach 127.0.0.1: by pointing its own domain at it (caught by
  // the Host check) or by posting a form at it (caught by the Origin check;
  // same-site cookies do not cover another port on this PC). A GET has no
  // Origin, so the browser's Sec-Fetch-Site covers those: /till/added changes
  // the sale. Scripts on this PC send no such header and are let through.
  app.use((request, response, next) => {
    response.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': CONTENT_SECURITY_POLICY,
      'Referrer-Policy': 'same-origin',
    });

    const host = request.headers.host ?? '';
    if (!LOCAL_HOSTNAMES.includes(request.hostname)) {
      return response.status(403).type('text').send(t('security.foreignHost'));
    }
    if (['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
      return response.status(403).type('text').send(t('security.foreignSite'));
    }
    const origin = request.headers.origin;
    if (!['GET', 'HEAD'].includes(request.method) && origin !== undefined && origin !== `http://${host}`) {
      return response.status(403).type('text').send(t('security.foreignOrigin'));
    }
    return next();
  });
  // Served from the shop's own machine. Nothing in this system is fetched
  // from the internet at the moment it is needed.
  app.use(express.static('public'));

  // After the static files, so only pages get it. One PC, several people:
  // Back after a sign-out must not show the last customer's page.
  app.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  // The bar is on every signed-in page, so the person, the open till, the
  // active language and the health light are known here rather than repeated
  // in each route.
  app.use((request, response, next) => {
    const user = userFromRequest(db, request);
    const lang = user
      ? normalizeLanguage(user.language)
      : detectBrowserLanguage(request.headers['accept-language']);
    const translate = translator(lang);

    response.locals.currentUser = user;
    response.locals.lang = lang;
    response.locals.languages = LANGUAGES;
    response.locals.t = translate;
    response.locals.isOwner = user?.role === 'owner';
    response.locals.canReport = Boolean(user && (user.role === 'owner' || user.role === 'manager'));
    response.locals.tillOpen = Boolean(user && currentOpenShift(db));
    response.locals.healthOk = Boolean(user && healthChecks({ db, backupDir, dataDir }).ok);
    response.locals.shopName = getSettings(db).shop_name;
    response.locals.currentPath = request.path;

    // Existing routes pass { ..., t } imported from strings.js. Swap that
    // default translator for the active request's translator so every screen
    // honours the user's or browser's language without touching every route.
    const render = response.render.bind(response);
    response.render = (view, options, callback) => {
      if (options && typeof options === 'object' && options.t === t) {
        return render(view, { ...options, t: translate }, callback);
      }
      return render(view, options, callback);
    };
    next();
  });

  // Answers only if the database does. The fuller checks are on /checks.
  app.get('/health', (request, response) => {
    db.prepare('SELECT 1').get();
    return response.json({ ok: true });
  });

  // The address bar on the till PC will be typed as the site itself, not
  // /login. There is no home page; the day starts by signing in.
  app.get('/', (request, response) => response.redirect('/login'));

  // The same form twice in a moment is one action (see duplicate-posts.js).
  app.use(duplicatePosts(db, { windowMs: duplicateWindowMs }));

  app.use('/products', productRoutes(db));
  const health = () => healthChecks({ db, backupDir, dataDir });
  app.use('/till', tillRoutes(db, health));
  app.use('/checks', checksRoutes(db, health));
  app.use('/sales', salesRoutes(db));
  app.use('/settings', settingsRoutes(db));
  app.use('/prices', pricesRoutes(db));
  app.use('/credit', creditRoutes(db));
  app.use('/shift', shiftRoutes(db));
  app.use('/stock', stockRoutes(db));
  app.use('/purchases', purchasesRoutes(db));
  app.use('/report', reportRoutes(db));
  app.use('/audit', auditRoutes(db));
  app.use('/users', userRoutes(db));
  app.use('/account', accountRoutes(db));
  app.use('/backup', backupRoutes(db, { envPath }));
  app.use('/setup', setupRoutes(db, { envPath, backupDir }));

  app.get('/login', (request, response) => {
    if (!db.prepare('SELECT 1 FROM users').get()) return response.redirect('/setup');
    return response.render('login', {
      failed: request.query.failed === '1',
      locked: request.query.locked === '1',
      t,
    });
  });

  app.post('/login', (request, response) => {
    // Every request at the till comes from loopback, so the address alone
    // would make one person's typos lock out the whole shop. The name keeps
    // each person's count their own.
    const typedName = String(request.body.name ?? '').trim().toLowerCase();
    const key = `${request.socket.remoteAddress ?? 'unknown'}|${typedName}`;

    if (isLocked(key)) {
      return response.redirect('/login?locked=1');
    }

    const user = findUserByName(db, request.body.name);
    // An unknown name is checked against a throwaway hash, so refusing it
    // takes as long as refusing a real name with a wrong PIN.
    const pinMatches = verifyPin(
      String(request.body.pin ?? ''),
      user?.pin_hash ?? NOBODY.hash,
      user?.pin_salt ?? NOBODY.salt
    );

    if (!user || !pinMatches) {
      // Which of the two was wrong is deliberately not said: it would confirm
      // whether a name exists to anyone trying PINs.
      recordFailure(key);
      return response.redirect('/login?failed=1');
    }

    clearFailures(key);
    response.cookie('sid', createSession(user.id), { httpOnly: true, sameSite: 'strict' });
    return response.redirect('/till');
  });

  // The end of a shift. Without this the only way to stop being the name on the
  // next sale was to close the browser.
  app.post('/logout', (request, response) => {
    destroySession(tokenFromRequest(request));
    response.clearCookie('sid');

    return response.redirect('/login');
  });

  // Express's own 404 replaces the security headers with a bare policy.
  // A missing page still has to refuse framing and foreign form posts.
  app.use((request, response) => {
    response.status(404).type('text').send('Not found');
  });

  // A thrown database error used to dump a stack onto the till PC. The live
  // cart is still in memory; this page is only what they see instead of a crash.
  app.use((error, request, response, next) => {
    // Refused while the body was still being read, before the bar's details
    // exist, so the error page cannot be built and Express would print a stack.
    if (error.type === 'entity.too.large') {
      return response.status(413).type('text').send(t('security.fieldTooLong'));
    }
    console.error(error);
    if (response.headersSent) return next(error);
    return response.status(500).render('error', { t });
  });

  return app;
}

if (import.meta.main) {
  const db = openDatabase(process.env.DB_PATH);
  migrateWithBackup(db, 'migrations', 'backups', sealingPassphrase(process.env.BACKUP_PASSPHRASE));
  startBackupSchedule(db, 'backups', { passphrase: () => sealingPassphrase(process.env.BACKUP_PASSPHRASE) });
  // Loopback only: the till browser runs on this PC. Listening on every
  // interface would put the catalogue and sales on the shop wifi.
  const port = process.env.PORT;
  const server = await listenLoopback(createApp(db), port);
  if (
    afterTillBind(server, port, {
      openBrowser: process.env.OPEN_BROWSER === '1',
    })
  ) {
    process.exit(0);
  }
}
