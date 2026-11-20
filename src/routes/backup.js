import express from 'express';
import { existsSync } from 'node:fs';
import { MIN_PASSPHRASE, writeUsbBackup } from '../lib/usb-backup.js';
import { backupPassphraseSet, saveBackupPassphrase } from '../lib/backup.js';
import { userFromRequest } from '../lib/session.js';
import { isRefusal } from '../lib/refusal.js';
import { t } from '../lib/strings.js';

// The copy that leaves the building. Owner only: it is the whole shop on a
// stick, and the passphrase that seals it is theirs.
export function backupRoutes(db, { envPath = '.env' } = {}) {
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
        title: t('usb.title'),
        message: t('usb.denied'),
      });
      return null;
    }
    return user;
  };

  const show = (
    response,
    { error = null, status = 200, folder = '', written = null, passError = null, passSaved = false } = {}
  ) =>
    response.status(status).render('backup', {
      error,
      folder,
      written,
      passError,
      passSaved,
      passphraseSet: backupPassphraseSet(),
      minLength: MIN_PASSPHRASE,
      t,
    });

  router.get('/', (request, response) => {
    if (!ownerOr(request, response)) return undefined;
    return show(response);
  });

  router.post('/', (request, response) => {
    const user = ownerOr(request, response);
    if (!user) return undefined;

    const folder = String(request.body.folder ?? '').trim();
    const passphrase = String(request.body.passphrase ?? '');
    const refuse = (error) => show(response, { error, folder, status: 400 });

    if (passphrase.length < MIN_PASSPHRASE) return refuse(t('usb.short'));
    if (passphrase !== String(request.body.passphrase_again ?? '')) return refuse(t('usb.mismatch'));
    if (folder === '' || !existsSync(folder)) return refuse(t('usb.noDrive'));

    const written = writeUsbBackup(db, { targetDir: folder, passphrase, userId: user.id });
    return show(response, { folder, written });
  });

  // The passphrase for the hourly backups on this PC, for a shop set up before
  // the setup page asked for one.
  router.post('/passphrase', (request, response) => {
    if (!ownerOr(request, response)) return undefined;

    const passphrase = String(request.body.backup_passphrase ?? '');
    const refuse = (passError) => show(response, { passError, status: 400 });
    if (passphrase !== String(request.body.backup_passphrase_again ?? '')) return refuse(t('setup.passphraseMismatch'));
    try {
      saveBackupPassphrase(envPath, passphrase);
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return refuse(error.message);
    }
    return show(response, { passSaved: true });
  });

  return router;
}
