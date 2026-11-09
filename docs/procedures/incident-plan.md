# Incident plan

What to do when something goes wrong. Each section starts with the first thing to do, because that is the part people need under pressure.

Keep a printed copy **away from the till PC** (at home, with the USB drive). If the PC is gone, this document on the PC is gone with it.

**Who to call first: the owner.** Then the developer.

| Role | Name | Phone |
|---|---|---|
| Owner | | |
| Developer | | |
| Card machine provider | | |
| Accountant | | |

---

## The till stops working, the shop is open

**First: keep selling on paper.** Write each sale on a numbered sheet: time, items, amount, how paid, and the customer name for credit. Do not stop trading to fix the computer.

1. Restart the PC. The till starts by itself when you sign in to Windows.
2. Still not working: call the developer.
3. Once it is back: credit taken on paper goes into the credit book as **They took** with the **paper date** filled in (manager or owner). Cash sales on paper go in as a normal sale, or are kept on paper and given to the accountant with the day's takings.

## Power cut

The UPS keeps the till alive for a few minutes. **First: finish the sale on screen, then let the PC shut down if the generator does not come on.** The database is written so that a sale is either recorded completely or not at all. A power cut cannot leave half a sale.

After power returns, check the light on the top bar is green.

## The light is red

Tap it. It says which check failed:

| Check | What to do |
|---|---|
| Backup | Restart the till program. Still red after an hour: call the developer. |
| USB copy | Owner: **USB backup** on the top bar, this week. |
| Disk space | Call the developer. Old backups in the `backups` folder can be moved to the USB drive. |
| Clock | **Stop and fix it before selling.** Set the date and time in Windows. A wrong clock puts sales on the wrong day. |

## The PC is dead, stolen or burnt

**First: get a replacement PC. Do not try to recover the old one in the shop.**

1. Set up the new PC and the till software: [PC and network checklist](pc-and-network-checklist.md), section 1.
2. Restore the latest USB copy: plug in the USB drive, close the till, and run
   `npm run restore-db E:\spaza-backups\pos-YYYY-MM-DD-HHmm.db.enc`
   (use the newest file on the drive). Type the owner's passphrase when asked.
3. Start the till and check the last day on the USB copy is there: **Past sales**, and two or three credit customers' balances.
4. Anything after the USB copy is lost. Rebuild it from the paper slips, card machine slips and the credit customers' own memory.
5. **Stolen:** report it to the police, and follow **Customer information may have been exposed** below.

## The database is damaged

The till shows an error on every screen, or will not start, after a crash.

1. Close the till.
2. Restore the newest hourly backup from the `backups` folder:
   `npm run restore-db backups\pos-YYYY-MM-DD-HHmm.db.enc`
   It asks for the `BACKUP_PASSPHRASE` from the till's `.env`. The restore checks the backup is readable before it touches anything, and saves what was there as `before-restore-….db`.
3. If that backup is damaged too, try the one before it, then the USB copy.

## A PIN is known to someone else

**First: change it.** The owner opens **People**, sets a new PIN for that person, and gives it to them privately.

If it was a manager or owner PIN, also look at the **Audit log** for anything done in their name that they did not do.

## Someone has left the shop

The owner opens **People** and **retires** them the same day. Their past sales keep their name. Nobody can sign in as them.

## Money is missing

**First: do not accuse anyone. Collect the facts.**

1. Recount the drawer with two people.
2. Look at the cash-up for that shift: **Audit log → Cash up → Open cash-up**. Check **Who did what**.
3. Look at the audit log for that period: drops, things taken off sales, sales cleared, voids, returns, discounts.
4. Compare the card machine slip with the till's card total.
5. Write down what you found. If it happens again, the pattern is the evidence.

## The USB drive is lost

The copy on it is locked with the owner's passphrase, so whoever finds it cannot read it. Still:

1. Buy a new drive and make a fresh USB copy the same day.
2. If you think the passphrase may also be known, choose a new one for the new copies.

## Customer information may have been exposed

For example: the PC was stolen without BitLocker on, a USB copy and its passphrase were both lost, or someone copied the database.

POPIA requires the shop to tell the **Information Regulator** and the **affected customers**, as soon as reasonably possible after finding out (section 22).

1. Write down what happened, when, and what information was involved (names, phone numbers, addresses, what they owe).
2. Report it to the Information Regulator: [inforegulator.org.za](https://inforegulator.org.za/). They have a security compromise form.
3. Tell the affected customers: what happened, what information, and what you are doing about it.
4. Change all PINs. Make a new USB passphrase.

See [POPIA basics](popia-basics.md).

## Monthly restore test

**A backup that has never been restored is not a backup.** Once a month, on a PC that is *not* the till (a laptop is fine):

1. Copy the till software onto it as in the [PC and network checklist](pc-and-network-checklist.md), section 1, but **skip the autostart step**: this is not the till.
2. In a PowerShell window in that copy:
   ```
   mkdir C:\restore-test
   $env:DB_PATH = "C:\restore-test\pos.db"
   npm run restore-db E:\spaza-backups\pos-YYYY-MM-DD-HHmm.db.enc
   ```
3. Type the passphrase. It should say **Integrity check on the restored database: ok**.
4. Start it (`npm start`) and check yesterday's sales and a few credit balances are there.
5. Write the date and the result in the back of this document.
