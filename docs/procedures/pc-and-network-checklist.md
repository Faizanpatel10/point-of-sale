# PC and network checklist

For the owner or developer setting up the till PC, and checking it once a month. Tick each line.

---

## 1. Setting up the till software

On a new or replacement PC:

- [ ] Install **Node.js LTS** from [nodejs.org](https://nodejs.org/).
- [ ] Copy the till software folder onto the PC (from the developer's copy of the code).
- [ ] In a PowerShell window in that folder: `npm install`
- [ ] Copy `.env.example` to `.env`. It holds `PORT=3000` and `DB_PATH=./data/pos.db`. Never put `.env` in the code repository.
- [ ] *(Optional, instead of the two lines above)* On a PC with Python 3, run `python3 scripts/deploy_setup.py`. It runs `npm install`, asks you for the port, database path, and backup passphrase (it does not invent them), and writes `.env` so only you can read it. It can also push the code, including `docs/`, to a **private** GitHub repo. It does not choose the owner PIN: you still fill in the setup page. `.env`, `data/`, and `backups/` are never pushed. If GitHub is not logged in it stops and tells you to run `gh auth login` yourself.
- [ ] Either restore the shop's data (see the [incident plan](incident-plan.md)), **or**, for a brand-new shop, start the till and fill in the **setup** page it opens on: optional shop name, the owner's real name, preferred language (English, Gujarati or Hindi — native or romanised), a PIN that is not obvious, and the hourly-backup passphrase (at least 12 characters). The page only appears while the till has nobody in it.
- [ ] *(Optional automated verification on a fresh copy before go-live)* Run `python3 scripts/e2e_setup.py --verify` (uses Python 3 stdlib only, works offline) to confirm setup, encrypted backups, purchases, sales, credit, reports, multi-language switching, and cash-up all pass end-to-end.
- [ ] The hourly-backup passphrase is set: on the setup page, or for a restored shop by the owner under **Hourly backups** on the **USB backup** screen. Write it down and keep it at home with the USB passphrase: without it the hourly backups cannot be restored. Until it is set the light stays red.
- [ ] `npm run install-autostart`. The till now starts when anyone signs in to Windows.
- [ ] Restart the PC. The till should open in the browser by itself. Sign in. The light on the top bar stays red until the first USB copy is made, then goes green.

## 2. The PC itself

- [ ] **BitLocker** (Windows Pro) or **Device encryption** (Windows Home) is **on** for the C: drive.
      *Settings → Privacy & security → Device encryption*, or search for "BitLocker".
      This is what protects the database if the PC is stolen. The till software does not encrypt it.
- [ ] The BitLocker **recovery key** is saved somewhere away from the shop (printed at home, or in the owner's Microsoft account). Without it a failed disk cannot be read.
- [ ] Windows sign-in has a **password**, not blank. Cashiers do not know it.
- [ ] The Windows screen locks after **15 minutes** idle (*Settings → Accounts → Sign-in options*). The till locks itself after an hour as well.
- [ ] **Windows Update** is on. Updates install outside trading hours (*Active hours*).
- [ ] **Microsoft Defender** antivirus is on. No other antivirus is needed.
- [ ] Nothing else is installed or used on the till PC: no browsing, no email, no games, no personal accounts.
- [ ] The browser **does not offer to save passwords**. Otherwise it remembers the PIN typed at sign-in or for a manager, and fills it in for the next person.
      Edge: *Settings → Profiles → Passwords → Offer to save passwords* off. Chrome: *Settings → Autofill and passwords → Google Password Manager → Settings → Offer to save passwords* off. Delete any PINs it has already saved there.
- [ ] **Remote Desktop is off** (*Settings → System → Remote Desktop*).
- [ ] The PC is plugged into the **UPS**, and the UPS has been tested by pulling its plug for 30 seconds during a quiet moment.
- [ ] Date, time and time zone (**Johannesburg**) are correct and set automatically.

## 3. The network

The till does not need the internet to sell. It only accepts connections from the till PC itself (`127.0.0.1`), so other devices on the Wi-Fi cannot open it.

- [ ] The till PC is on its **own Wi-Fi network** (or cable), separate from staff phones and customers.
      Most routers have a "guest network" switch: put phones and customers on the guest network.
- [ ] The router's **admin password** has been changed from the one printed on it.
- [ ] Wi-Fi uses **WPA2 or WPA3**, with a strong password.
- [ ] **Windows Firewall** is on for all networks (*Windows Security → Firewall & network protection*).
- [ ] No port forwarding is set up on the router for the till.

## 4. Backups

- [ ] The `backups` folder fills with an hourly `pos-….db.enc` file while the till is open. (Plain `pos-….db` or `before-restore-….db` files are from before `BACKUP_PASSPHRASE` was set; they can be read by anyone who copies them. While any is in the folder the light stays red: move them to the owner's USB drive.)
- [ ] The owner has a **USB drive** for the shop, and a **passphrase** written down and kept at home.
- [ ] A **USB copy** is made at least once a week (**USB backup** on the top bar), and the drive goes home with the owner.
- [ ] The **monthly restore test** in the [incident plan](incident-plan.md) is done, and the date written down.
- [ ] A copy of the **till software's code** is kept off the PC (a private online repository, or on the USB drive). Without it, a replacement PC has nothing to install. `python3 scripts/deploy_setup.py` can do that push when you say yes; it refuses a public repo. The copy includes `docs/`. It does not include `.env`, the database, or backups.

## 5. People

- [ ] Everyone who works the till has **their own name and PIN**. Nobody shares.
- [ ] Only the people who need it are **manager**. Only the owner is **owner**.
- [ ] Every **three months** the owner gives everyone a new PIN (**People** screen). The till does not force this; it is on this list instead.
- [ ] Anyone who leaves is **retired** on the People screen the same day.

## Monthly check

| Month | Backups hourly | USB weekly | Restore test | BitLocker on | Updates | PINs (quarterly) | Initials |
|---|---|---|---|---|---|---|---|
| | | | | | | | |
| | | | | | | | |
| | | | | | | | |
