import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { createUser } from '../src/lib/users.js';
import { encryptBackup, decryptBackup, writeUsbBackup } from '../src/lib/usb-backup.js';

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');
const PASSPHRASE = 'brown bread at seven';

test('what goes in comes back out with the right passphrase', () => {
  const plain = Buffer.from('SQLite format 3\u0000 sales and credit');
  const sealed = encryptBackup(plain, PASSPHRASE);

  assert.equal(sealed.includes('SQLite format 3'), false, 'nothing readable on the stick');
  assert.deepEqual(decryptBackup(sealed, PASSPHRASE), plain);
});

test('the same backup sealed twice looks different, so two files give nothing away', () => {
  const plain = Buffer.from('same data');
  assert.notDeepEqual(encryptBackup(plain, PASSPHRASE), encryptBackup(plain, PASSPHRASE));
});

test('a wrong passphrase or a changed byte is refused, not turned into a broken database', () => {
  const sealed = encryptBackup(Buffer.from('sales'), PASSPHRASE);
  assert.throws(() => decryptBackup(sealed, 'brown bread at eight'), /passphrase is wrong or the file is damaged/);

  const tampered = Buffer.from(sealed);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptBackup(tampered, PASSPHRASE), /passphrase is wrong or the file is damaged/);

  assert.throws(() => decryptBackup(Buffer.from('not ours'), PASSPHRASE), /not a USB backup/);
});

// The sentence is for the owner; the original error stays attached for
// whoever has to work out which of the two it was.
test('a refused USB backup keeps the underlying crypto error as its cause', () => {
  const sealed = encryptBackup(Buffer.from('sales'), PASSPHRASE);
  assert.throws(
    () => decryptBackup(sealed, 'brown bread at eight'),
    (error) => error.cause instanceof Error && /authenticate/i.test(error.cause.message)
  );
});

function shop() {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  const owner = createUser(db, { name: 'Ayesha', pin: '4917', role: 'owner' });
  db.prepare('INSERT INTO categories (name) VALUES (?)').run('Marker');
  const stick = mkdtempSync(join(tmpdir(), 'pos-usb-'));
  return { db, owner, stick, done: () => (db.close(), rmSync(stick, { recursive: true, force: true })) };
}

test('a USB backup is one sealed file in its own folder that opens back into the database', () => {
  const { db, owner, stick, done } = shop();

  try {
    const path = writeUsbBackup(db, {
      targetDir: stick,
      passphrase: PASSPHRASE,
      userId: owner,
      now: new Date(2026, 7, 22, 18, 5),
    });

    assert.equal(path, join(stick, 'spaza-backups', 'pos-2026-08-22-1805.db.enc'));
    assert.deepEqual(readdirSync(join(stick, 'spaza-backups')), ['pos-2026-08-22-1805.db.enc'], 'no plain copy left beside it');

    const restoredDir = mkdtempSync(join(tmpdir(), 'pos-usb-open-'));
    try {
      const plainPath = join(restoredDir, 'check.db');
      writeFileSync(plainPath, decryptBackup(readFileSync(path), PASSPHRASE));
      const opened = openDatabase(plainPath);
      assert.equal(opened.prepare("SELECT COUNT(*) AS n FROM categories WHERE name = 'Marker'").get().n, 1);
      opened.close();
    } finally {
      rmSync(restoredDir, { recursive: true, force: true });
    }

    const audit = db.prepare("SELECT user_id, after FROM audit_log WHERE action = 'USB_BACKUP'").get();
    assert.equal(audit.user_id, owner);
    assert.equal(JSON.parse(audit.after).file, 'pos-2026-08-22-1805.db.enc');
    assert.equal(audit.after.includes(PASSPHRASE), false, 'the passphrase is never written down');
  } finally {
    done();
  }
});

test('a short passphrase is refused and nothing is written', () => {
  const { db, owner, stick, done } = shop();

  try {
    assert.throws(
      () => writeUsbBackup(db, { targetDir: stick, passphrase: 'short pass', userId: owner }),
      /at least 12 characters/
    );
    assert.deepEqual(readdirSync(stick), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'USB_BACKUP'").get().n, 0);
  } finally {
    done();
  }
});

test('a drive that is not there is refused with a plain message', () => {
  const { db, owner, stick, done } = shop();

  try {
    assert.throws(
      () => writeUsbBackup(db, { targetDir: join(stick, 'no-such-drive'), passphrase: PASSPHRASE, userId: owner }),
      /cannot be found/
    );
  } finally {
    done();
  }
});