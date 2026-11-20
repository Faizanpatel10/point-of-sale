import express from 'express';
import { createUser, listUsers, setUserRole, setUserPin, setUserActive } from '../lib/users.js';
import { pinProblem, verifyPin } from '../lib/pin.js';
import { userFromRequest, destroySessionsFor, tokenFromRequest } from '../lib/session.js';
import { isLocked, recordFailure, clearFailures } from '../lib/login-throttle.js';
import { isRefusal } from '../lib/refusal.js';
import { t } from '../lib/strings.js';

const ROLES = ['cashier', 'manager', 'owner'];

// The message for a PIN someone has just chosen, or null if it will do.
export function newPinError(pin, again) {
  const problem = pinProblem(pin);
  if (problem === 'short') return t('pin.short');
  if (problem === 'obvious') return t('pin.obvious');
  if (String(pin) !== String(again ?? '')) return t('pin.mismatch');
  return null;
}

// Who works the till, and with what authority. Only the owner: whoever can
// hand out a manager role can authorise anything.
export function userRoutes(db) {
  const router = express.Router();

  const ownerOr = (request, response) => {
    const user = userFromRequest(db, request);
    if (!user) {
      response.redirect('/login');
      return null;
    }
    if (user.role !== 'owner') {
      response.status(403).render('settings/denied', {
        t,
        title: t('users.title'),
        message: t('users.denied'),
      });
      return null;
    }
    return user;
  };

  const showList = (response, { error = null, status = 200, name = '', role = 'cashier' } = {}) =>
    response.status(status).render('users/index', { users: listUsers(db), roles: ROLES, error, name, role, t });

  router.get('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;
    return showList(response);
  });

  router.post('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    const name = String(request.body.name ?? '').trim();
    const role = String(request.body.role ?? '');
    const refuse = (error) => showList(response, { error, status: 400, name, role });

    if (name === '') return refuse(t('users.nameNeeded'));
    if (!ROLES.includes(role)) return refuse(t('users.badRole'));
    const pinError = newPinError(request.body.pin, request.body.pin_again);
    if (pinError) return refuse(pinError);

    try {
      createUser(db, { name, pin: String(request.body.pin), role });
    } catch (error) {
      if (!isRefusal(error, 'NAME_TAKEN')) throw error;
      return refuse(t('users.nameTaken'));
    }
    return response.redirect('/users');
  });

  const ownerAction = (path, act) =>
    router.post(`/:id/${path}`, (request, response) => {
      const owner = ownerOr(request, response);
      if (!owner) return undefined;
      if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(request.params.id)) {
        return response.status(404).send('Not found');
      }

      const error = act(Number(request.params.id), request.body, owner, request);
      if (error) return showList(response, { error, status: 400 });
      return response.redirect('/users');
    });

  const lastOwner = (fn) => {
    try {
      fn();
      return null;
    } catch (error) {
      if (!isRefusal(error, 'LAST_OWNER')) throw error;
      return t('users.needOwner');
    }
  };

  ownerAction('role', (userId, body, owner) => {
    const role = String(body.role ?? '');
    if (!ROLES.includes(role)) return t('users.badRole');
    return lastOwner(() => setUserRole(db, { userId, role, byUserId: owner.id }));
  });

  ownerAction('pin', (userId, body, owner, request) => {
    const pinError = newPinError(body.pin, body.pin_again);
    if (pinError) return pinError;
    setUserPin(db, { userId, pin: String(body.pin), byUserId: owner.id });
    destroySessionsFor(userId, { except: tokenFromRequest(request) });
    return null;
  });

  ownerAction('retire', (userId, body, owner) =>
    lastOwner(() => setUserActive(db, { userId, active: false, byUserId: owner.id }))
  );

  ownerAction('restore', (userId, body, owner) => {
    setUserActive(db, { userId, active: true, byUserId: owner.id });
    return null;
  });

  return router;
}

// Changing your own PIN. Knowing the current one is the proof it is you, not
// someone who found the till signed in.
export function accountRoutes(db) {
  const router = express.Router();

  router.use((request, response, next) =>
    userFromRequest(db, request) ? next() : response.redirect('/login')
  );

  const showForm = (response, { error = null, status = 200, changed = false } = {}) =>
    response.status(status).render('account/pin', { error, changed, t });

  router.get('/pin', (request, response) => showForm(response, { changed: request.query.changed === '1' }));

  router.post('/pin', (request, response) => {
    const user = userFromRequest(db, request);
    const row = db.prepare('SELECT pin_hash, pin_salt FROM users WHERE id = ?').get(user.id);

    // Same five tries as sign-in, so the current PIN cannot be walked through
    // by whoever finds the till signed in.
    const key = `account|${user.id}`;
    if (isLocked(key)) return showForm(response, { error: t('login.locked'), status: 400 });
    if (!verifyPin(String(request.body.current_pin ?? ''), row.pin_hash, row.pin_salt)) {
      recordFailure(key);
      return showForm(response, { error: t('pin.wrongCurrent'), status: 400 });
    }
    clearFailures(key);
    const pinError = newPinError(request.body.pin, request.body.pin_again);
    if (pinError) return showForm(response, { error: pinError, status: 400 });

    setUserPin(db, { userId: user.id, pin: String(request.body.pin), byUserId: user.id });
    destroySessionsFor(user.id, { except: tokenFromRequest(request) });
    return response.redirect('/account/pin?changed=1');
  });

  return router;
}
