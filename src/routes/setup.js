import express from 'express';
import { backupDatabase, backupPassphraseSet, saveBackupPassphrase, sealingPassphrase } from '../lib/backup.js';
import { createUser } from '../lib/users.js';
import { saveSettings } from '../lib/settings.js';
import { MIN_PASSPHRASE } from '../lib/usb-backup.js';
import { isRefusal } from '../lib/refusal.js';
import { t, normalizeLanguage } from '../lib/strings.js';
import { newPinError } from './users.js';

// The first screen on a new till: the owner's account and the passphrase that
// locks the backups. Closed for good once anyone exists, retired or not, so it
// can never hand someone a second owner account.
export function setupRoutes(db, { envPath, backupDir }) {
  const router = express.Router();
  const nobodyYet = () => !db.prepare('SELECT 1 FROM users').get();

  const show = (response, { error = null, status = 200, name = '', shopName = '', language = null } = {}) =>
    response.status(status).render('setup', {
      error,
      name,
      shopName,
      selectedLanguage: normalizeLanguage(language ?? response.locals.lang),
      askPassphrase: !backupPassphraseSet(),
      minLength: MIN_PASSPHRASE,
      t,
    });

  router.get('/', (request, response) => (nobodyYet() ? show(response) : response.redirect('/login')));

  router.post('/', (request, response) => {
    if (!nobodyYet()) return response.status(403).type('text').send(t('setup.closed'));

    const shopName = String(request.body.shop_name ?? '').trim();
    const name = String(request.body.name ?? '').trim();
    const language = normalizeLanguage(request.body.language ?? response.locals.lang);
    const refuse = (error) => show(response, { error, status: 400, name, shopName, language });

    if (name === '') return refuse(t('users.nameNeeded'));
    const pinError = newPinError(request.body.pin, request.body.pin_again);
    if (pinError) return refuse(pinError);

    if (!backupPassphraseSet()) {
      const passphrase = String(request.body.passphrase ?? '');
      if (passphrase !== String(request.body.passphrase_again ?? '')) return refuse(t('setup.passphraseMismatch'));
      try {
        saveBackupPassphrase(envPath, passphrase);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        return refuse(error.message);
      }
    }

    if (shopName !== '') saveSettings(db, { shop_name: shopName });
    createUser(db, { name, pin: String(request.body.pin), role: 'owner', language });
    // The first backup: none was taken while the till was empty. A backup
    // that cannot be written must not undo the setup; the hourly one tries
    // again and the light reports it.
    try {
      backupDatabase(db, backupDir, new Date(), sealingPassphrase(process.env.BACKUP_PASSPHRASE));
    } catch (error) {
      console.error(error);
    }
    return response.redirect('/login');
  });

  return router;
}
