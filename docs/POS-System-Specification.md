# Spaza Shop POS System — Full Specification

**Version 1.3 · Drafted August 2026, updated November 2026 · South Africa**

*1.1 adds what was decided and built for access control, credit, closing the day, stock reordering, the health light and USB backups, and links the shop's written procedures (§17).*

*1.2 records that there is no card surcharge, that stock has no column of its own, one sale per signed-in person, product changes for managers and owners only, sealed hourly backups, and the USB copy as a weekly target. Later in November: whole-number money enforced by the database, a sealed before-restore copy, a first-run setup page (§8.9), and the hourly-backup passphrase set from the till (§8.13). The shop does not charge or show VAT (§8.6).*

*1.3 records everything completed through Phase 5 and multi-language support: optional shop name and language picker on first-run `/setup`, editable manager PIN threshold on `/settings`, owner **Categories & markups** editor (`/settings/categories`), atomic **Open packs** break-pack action on Stock, full Phase 4 supplier invoice capture (`/purchases`) with pack-size cost calculation and <10% margin-squeeze alerts, full Phase 5 weekly/monthly/custom period reports (`/report/period`) and shop-wide price-change log (`/report/prices`), past-sales date filtering (`/sales?date=`), `GIVEAWAY` stock/audit tracking, Gujarati and Hindi UI support in **both native and romanised scripts** (per-user preference + first-run setup + browser `Accept-Language` default, with English-only receipts), unified two-tier navigation and button sizing, automated Python E2E verification (`scripts/e2e_setup.py`), and an assisted install that writes deployment config only from answers you give and can push the code plus `docs/` to a private GitHub repo (`scripts/deploy_setup.py`). `.env`, the database, and backups are never part of that push.*

---

## 1. What we are building

A complete point-of-sale and shop-management system for a single shop, built in-house rather than purchased. The shop does not charge or show VAT.

The system replaces four things that are currently done by hand:

1. Reading the price off the product and taking cash
2. Writing credit customers into a paper book
3. Working out cost price and markup off supplier bills
4. Having no idea what actually happened in the shop on any given day

It must run entirely on one computer in the shop, keep working when the internet is down, and be usable by staff who are not comfortable with computers.

**This system is for the owner's own use. It is not for resale.**

---

## 2. The shop

| Aspect | Detail |
|---|---|
| Type | General dealer / spaza, single location |
| Product lines | 500–800 |
| Barcodes | Products carry manufacturer barcodes; the shop has never scanned them |
| Current pricing | Price written on the product by hand |
| Payment methods | Cash, card (tap & insert), EFT, and credit |
| Card handling | 3% surcharge currently added to the customer. The till does not add one: surcharging is prohibited (§8.6) |
| Credit terms | Settled end of day, end of week, or end of month |
| Airtime / electricity | Separate machine — **out of scope** |
| Power | Generator or inverter — the shop keeps trading through load shedding |
| Tax | Not charged or shown |
| Languages | English, Gujarati, Hindi |
| Owner presence | Not at the shop every day — remote visibility required |

---

## 3. Design principles

These are non-negotiable. Every design decision below traces back to one of them.

**1. The shop must never stop selling.**
No internet dependency, no cloud dependency, no login server. If the network is down for a week the till keeps working.

**2. A cashier must learn it in ten minutes.**
Big buttons, few screens, no jargon, no nested menus. If a screen needs explaining, it is wrong.

**3. Every rand that leaves must have a name on it.**
Discounts, rounding, giveaways and credit are four different things. Recording them as one number is how shops get robbed.

**4. The owner sees the shop from their phone.**
Read-only, no ability to break anything remotely.

**5. Zero monthly software cost.**
The only recurring cost in this system is card transaction fees, which exist anyway.

**6. Boring technology.**
Every dependency is a thing that can break at 7am on a Saturday. Fewer is better.

---

## 4. Technology stack

### Recommendation

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js (LTS) | Well known to the developer, excellent AI-assisted tooling |
| Web framework | Express | Minimal, stable, nothing clever |
| Database | SQLite (via `better-sqlite3`), WAL mode | Single file. Survives power loss. No server to install or maintain. |
| Templating | EJS, server-rendered | Page loads are instant; no build step to break |
| Till interactivity | Vanilla JavaScript | The till screen is the one thing that must never fail |
| Receipt printing | ESC/POS over USB | Universal thermal printer standard |
| Barcode scanner | HID keyboard-wedge | Plugs in and acts as a keyboard. No driver, no code. |
| Authentication | 4-digit PIN per user | Cashiers will not type passwords fifty times a day |
| Remote dashboard | Cloudflare Workers + D1 | Free tier, always on |
| Backups | Encrypted push to Cloudflare R2 | Free tier, 10 GB |
| Remote access to the PC | Tailscale (Personal plan, free) | Private network, no port forwarding |
| Version control | Git + private GitHub repo | `scripts/deploy_setup.py` installs dependencies, asks for deployment settings, and pushes only to a private repo (docs included; `.env`, database, and backups excluded). It does not commit, and it does not choose the owner PIN. |

### Note on the alternative

An ASP.NET Core + SQLite build would also work, and the developer has coursework experience with it. The choice matters far less than these three things, which apply either way:

- SQLite in **WAL mode** with synchronous writes
- Backups that are actually tested by restoring them
- A till screen with no network calls in the critical path

Node is recommended because it iterates faster with Claude Code and has a smaller deployment footprint, not because .NET is wrong.

### Deliberately excluded

- **SQL Server** — a separate service to install, patch and break. Unnecessary at this scale.
- **Cloud-hosted application** — makes the shop unable to trade during an outage.
- **React / heavy frontend framework** — build step, dependency churn, more failure modes on the one screen that matters most.
- **Card machine integration** — certification burden, no benefit. The cashier taps the card on the existing machine, then presses "Card" on the till.

---

## 5. Architecture

```
                        THE SHOP
    ┌──────────────────────────────────────────────┐
    │  Shop PC                                     │
    │                                              │
    │   Browser (kiosk mode)                       │
    │        │                                     │
    │   Express app  ──── SQLite file  ← THE TRUTH │
    │        │                                     │
    │   ├── Barcode scanner (USB, keyboard-wedge)  │
    │   ├── Thermal receipt printer (USB)          │
    │   └── Cash drawer (opens off the printer)    │
    │                                              │
    │   Card machine — standalone, not connected   │
    └──────────────────┬───────────────────────────┘
                       │  when internet is available
                       │  (queued if not)
                       ▼
    ┌──────────────────────────────────────────────┐
    │  Encrypted DB snapshot  →  Cloudflare R2     │
    │  Summary data           →  Workers + D1      │
    └──────────────────┬───────────────────────────┘
                       ▼
              Owner's phone (read-only dashboard)
```

**The critical rule: the arrow only points outward.** The cloud never writes back into the shop database. That single constraint eliminates an entire category of sync bugs, conflicts and corruption.

If the internet is down, sales queue locally and push when it returns. Nothing is lost and nothing is blocked.

---

## 6. Hardware

Hardware is being sourced separately. Confirm these before purchase:

| Item | Requirement | Notes |
|---|---|---|
| PC | Any machine from the last ~8 years; SSD strongly preferred | An SSD matters more than the CPU |
| **UPS on the till** | 600–1000 VA | **Still required even with a generator.** Generator switchover has a gap of several seconds, and generator power is dirty. This is what stops a half-written sale corrupting the database. |
| Barcode scanner | USB, HID keyboard-wedge mode | Do not buy a "programmable" scanner that needs software |
| Receipt printer | 80mm thermal, ESC/POS, USB | Epson TM-T20 series or an ESC/OS-compatible clone |
| Cash drawer | RJ11 kick-out port | Plugs into the printer, not the PC |
| Backup drive | Any USB stick or external drive | Second line of defence |
| Card machine | Already owned | Stays standalone |

The UPS is the single most important item on this list. Everything else is a convenience; the UPS is what protects the data.

---

## 7. Database design

### Core tables

| Table | Purpose | Key fields |
|---|---|---|
| `users` | Staff who can log in | name, pin_hash, role, language, active |
| `products` | The catalogue | name, name_gu, name_hi, category_id, cost_per_unit, selling_price, pack_size, vat_code, reorder_level, active. No stock column: stock is the sum of `stock_movements` |
| `product_barcodes` | One product may have several barcodes | product_id, barcode |
| `categories` | Grouping and default markup | name, default_markup_pct |
| `customers` | Credit account holders | name, phone, credit_limit, terms, notes, active |
| `suppliers` | Who stock is bought from | name, contact, address, vat_number |

### Transaction tables

| Table | Purpose | Key fields |
|---|---|---|
| `sales` | One row per completed sale | sale_number, user_id, datetime, total, status, void_reason, voided_by, voided_at, invoice_name, invoice_address, invoice_vat_number. New sales leave the buyer columns empty. There is no surcharge column |
| `sale_items` | Line items | sale_id, product_id, description, qty, unit_price, vat_code, line_total |
| `payments` | How a sale was paid — **many rows per sale** | sale_id, method, amount, reference |
| `adjustments` | Money given away, with a reason | sale_id, type, amount, reason, authorised_by, customer_id |
| `purchases` | Supplier invoices | supplier_id, invoice_number, date, subtotal, vat, total, captured_by |
| `purchase_items` | What was bought | purchase_id, product_id, qty, pack_size, cost_per_pack, cost_per_unit, vat_code |
| `customer_ledger` | The credit book | customer_id, type, amount, balance_after, sale_id, datetime, user_id |
| `stock_movements` | Every change in stock, ever | product_id, type, qty_change, reference, reason, datetime, user_id |
| `shifts` | Cash-up per person per day | user_id, opened_at, opening_float, closed_at, counted_cash, expected_cash, variance, counted_card, expected_card, card_variance |
| `cash_drops` | Cash taken from the drawer to the safe | shift_id, datetime, user_id, witness_id, amount |
| `refunds` / `refund_items` | Goods brought back after a sale | sale_id, datetime, user_id, reason, amount, method (cash / card / credit) |
| `held_sales` | A sale parked to serve the next customer | held_at, user_id, payload (the cart) |
| `price_history` | Every price change | product_id, old_price, new_price, reason, changed_at, user_id |
| `audit_log` | Every sensitive action | datetime, user_id, action, entity, entity_id, before, after |
| `settings` | Shop name, address, markup defaults, printer config | key, value |

### Two design decisions worth defending

**`payments` is a separate table, not a column on `sales`.** A customer can pay R50 cash and put R30 on credit. The moment you model payment as a single field you have to rewrite the whole system to support split payments — and split payments are normal in a shop like this.

**`stock_movements` records everything, including giveaways and write-offs.** Stock level is not a number you edit; it is the sum of its movements. This means you can always answer "why does the system think I have 12 loaves?" — which you cannot do today.

**As built:** every money and quantity column refuses anything but a whole number (migration 028), so a fraction of a cent cannot be stored even by a code path that forgot to check.

---

## 8. Modules

### 8.1 The Till

The screen where 95% of the working day happens.

**Adding items** — three ways, all equally valid:

1. **Scan the barcode.** Adds to the cart instantly.
2. **Tap a tile.** A grid of picture buttons for things with no barcode — loose sweets, single cigarettes, repacked goods, bread from a local baker.
3. **Search by name.** Type a few letters.

**Unknown barcode?** A box appears: *name, cost, selling price*. Fifteen seconds. The sale continues. This is how the catalogue builds itself — see §9.

**Payment.** Buttons for Cash, Card, EFT, Credit. Multiple can be used on one sale. Card takes the amount as it stands: there is no surcharge (§8.6). Cash shows change due. A sale of any size is paid the same way.

**Rules enforced by the till:**
- If Credit is selected, a customer must be chosen and their balance is checked against their limit
- A sale cannot be completed until payments plus adjustments equal the total

**As built:**
- **Tiles** sit on the till under the item box. A manager or owner chooses and orders them on the tile editor, reached from Products.
- **One sale per person.** Each signed-in person has their own sale in progress, so a second cashier on the same PC never rings goods onto someone else's customer. Signing back in after the idle lock brings the sale back. Held sales are shared: anyone serving can recall one.
- **No tax invoice.** A sale over R5,000 is paid like any other sale. The till does not ask for a customer's name, address or a tax number, and it does not store them.
- **No money without an open till.** Goods can be scanned, but payment and money off are refused until someone opens the till with a float, so every sale belongs to a cash-up.
- **Payments are more than nothing.** A zero or negative payment, or a negative discount or giveaway, is refused by the till and again by the database (migration 029).
- **Once part is paid**, a line cannot be taken off, lowered or cut in price if that would leave the sale worth less than what was paid. The sale is voided and rung again instead.

### 8.2 Money adjustments — the leakage problem

Four things currently look identical in the cash drawer. They get four separate buttons, and each one records **who authorised it**.

| Button | What it means | Recorded as |
|---|---|---|
| **Round down** | Customer pays R48 on R49.50 | Small variance. Expected and normal. |
| **Discount** | Customer negotiated R5 off | Comes out of gross margin |
| **Giveaway** | Bread and milk to someone who needs it | Stock out, no revenue. Not a sale. |
| **Credit** | Written to the customer's account | Money owed, not money lost |

At month-end this produces four numbers instead of one mystery:

> Rounding R340 · Discounts R890 · Giveaways R210 · Outstanding credit R4,300

**Why this matters more than it looks.** With everything lumped together, "the customer was short R5" is unfalsifiable. Repeated fifty times a month it is R250 that cannot be distinguished from theft. Splitting these apart, attaching a reason, and attaching a name is the single most valuable control in this system — and it costs nothing to build.

Set a threshold in settings: adjustments above (say) R20 require a manager PIN. Below it, the cashier can act freely.

**As built:** the threshold counts everything the cashier has taken off **this sale** on their own: round-downs, discounts, giveaways and price cuts together. Two R15 discounts on one sale need a manager for the second. Raising the quantity on a line whose price was cut counts the cut again for every extra item; if that crosses R20, the price has to be set again so a manager can sign for it.

### 8.3 Credit book

This replaces the paper book, and it is the reason this system will beat anything you could buy.

**Per customer:** name, phone, credit limit, terms (daily / weekly / monthly), current balance.

**Features:**
- Charge a sale to an account from the till
- Record a payment against an account (partial payments allowed)
- Full transaction history — every purchase and payment, dated
- Printable or shareable statement
- Ageing view: who owes what, and for how long
- Over-limit warning at the till, overridable with a manager PIN
- Overdue list on the owner's dashboard

**As built:**
- **Ageing** splits each balance into 0–7 days, 8–30, 31–60 and over 60, by shop date. Payments clear the oldest charges first. The credit list shows a total row for the whole book.
- **Statement**: printable, oldest line first, with a running balance and the ageing buckets. It doubles as the customer's POPIA copy of what the shop holds about them.
- **Over the limit at the till**: refused unless a manager or owner types their name and PIN. The override is on the audit log with the balance and limit at the time.
- **Paper entries**: a manager or owner can give a payment or a charge the date it was written in the paper book. Each backdated entry is on the audit log.
- **Who may do what**: anyone can record a payment. Only a manager or owner can record goods taken on credit from the credit page, set a limit, rename a customer, or delete a customer. Delete hides the customer and removes their phone and address; their history stays.
- **New names at the till**: credit to a name not already in the book needs a manager's name and PIN, so a misspelt name cannot quietly start a second account. The opening is on the audit log.
- **Accounts a cashier opens** on the credit page start with a limit of R0, so credit to them needs a manager until one sets a limit.
- **Returns from part-credit sales** take the credit share off the customer's balance, and only the rest is refunded in cash or on the card machine. After any return, the sale's page lists what went back, when and how (cash from the drawer, back on the card machine, off the customer's account), so the person at the drawer knows how much cash to hand over. This is on screen only; the printed receipt does not change.

**Why the paper book loses:** it cannot tell you total exposure, cannot age the debt, cannot be read from home, and cannot be recovered if it is lost or burnt. This can do all four.

### 8.4 Product catalogue

Every product carries:

- Name (English, plus optional Gujarati and Hindi)
- One or more barcodes
- Category
- **Pack size** — see below
- Cost per unit
- Selling price
- Stock quantity and reorder level (the quantity is worked out from the stock movements, never typed in)

**Pack size is critical.** A case of 24 Cokes costs R180. The real cost is R7.50 per can. Without pack size, every profit figure the system produces is wrong. The system does this division automatically on every purchase capture.

### 8.5 Purchases and the pricing engine

This replaces the manual calculation done on every supplier bill today.

**The workflow:**

1. Capture the supplier invoice — supplier, invoice number, date, line items, quantities, pack sizes, totals
2. System calculates true cost per single unit
3. System suggests a selling price using the category markup, or a markup you type
4. You accept or override. You always have the final say.
5. Stock increases automatically. Cost price updates.

**The feature that pays for the whole project:**

> ⚠ Bread cost rose from R14.00 to R16.00. You are still selling at R17.00. Margin is now 5.9%, down from 17.6%.

Right now, when a supplier quietly raises a price and nobody notices, that margin is lost silently and permanently. This is the number one way small shops lose money without knowing it, and the alert costs nothing to implement.

### 8.6 Tax

**The shop does not charge or show VAT.** No screen asks for a tax code or a tax number, and no receipt prints one. A sale of any amount is paid without a tax invoice.

The database columns from the earlier South African design are still there (`products.vat_code`, `sale_items.vat_code`, `settings.vat_number`, and the buyer columns on `sales`). New products are stored as `ZER` so those rows stay valid. Nothing reads them onto a screen or a receipt.

**Card surcharge: decided, none.** The till never adds one; migration 010 removed the setting.

### 8.7 Receipts

Three modes, chosen per sale:

- **Print** (default)
- **No receipt** — one button, sale still recorded in full
- **Reprint** — pulls up the last sale, or any past sale

Receipts are in English regardless of the till language, because they are tax documents.

### 8.8 Stock

- Live quantity per product, driven entirely by `stock_movements`
- Low-stock list, sorted by how fast the item moves
- Stock take mode: count, enter, system records the variance as its own movement type with a reason
- Waste and expiry write-offs, with a reason

**As built:** each product has an optional **reorder level** ("Order more at"), in units, or kilograms for weighed goods. A product at or under it is on the **Low stock** list, fastest seller over the last four weeks first; a product with no level set never appears. Anyone can read stock and the list. Only a manager or owner can receive, count, write off or set a reorder level.

### 8.9 Users and permissions

| Role | Can do |
|---|---|
| Cashier | Sell, take payment, small adjustments, look up credit balances |
| Manager | All of the above, plus large discounts, price changes, capture purchases, run reports |
| Owner | Everything, including user management, settings and reports |

Login is a 4-digit PIN. Every sale, adjustment, price change and stock movement carries the user who did it.

**As built: who can do what**

| | Cashier | Manager | Owner |
|---|:-:|:-:|:-:|
| Sell, take cash / card / EFT / credit, hold and recall | ✓ | ✓ | ✓ |
| Round down, discount or giveaway under the threshold (R20) | ✓ | ✓ | ✓ |
| Record a credit payment; look up balances and stock | ✓ | ✓ | ✓ |
| Count the drawer at cash-up, **blind** | ✓ | | |
| Authorise (with own name and PIN): an adjustment or a price cut at the till of R20 or more, void, return, going over a credit limit, cash to the safe | | ✓ | ✓ |
| See expected cash and card, the difference, and who did what at cash-up | | ✓ | ✓ |
| Receive, count, write off stock; set reorder levels | | ✓ | ✓ |
| Credit: goods taken from the credit page, backdated paper entries, limits, delete | | ✓ | ✓ |
| Reports and the audit log | | ✓ | ✓ |
| Add a new barcode from the till (quick-add) and see the product list | ✓ | ✓ | ✓ |
| Add, edit, retire and bring back products; arrange the till tiles | | ✓ | ✓ |
| Change a shelf price on the product form (recorded in price history and the audit log) | | ✓ | ✓ |
| The prices screen, product import, settings, people and PINs, USB backup | | | ✓ |

**As built: accounts and PINs**
- **First run:** while the database has no people at all, the sign-in screen sends you to a **setup** page. It asks for the owner's name and PIN (twice), and the hourly-backup passphrase (twice) if `.env` does not have one yet. Once anyone exists, the page is closed for good and refuses any attempt to use it.
- Everyone has their own name and PIN. Two people cannot share a name.
- A PIN is at least 4 digits. Obvious ones are refused: all the same (1111), a run (1234, 4321), a repeated pair (1212). PINs are stored hashed, never in plain text, and are never written to the audit log.
- Five wrong PINs in a row lock sign-in for a minute.
- An idle till signs itself out after **60 minutes**.
- The owner adds people, changes roles, resets PINs and retires people on the **People** screen. Each person can change their own PIN. The shop must always keep at least one active owner.
- People are **retired**, never deleted: their name stays on everything they did. The same is true of products and credit customers. Money records are never deleted; mistakes are corrected by voids and returns.
- Changing PINs every three months is a procedure, not enforced by the till ([checklist](procedures/pc-and-network-checklist.md)).
- The R20 threshold is stored in the `settings` table (`adjustment_threshold_cents`) and editable by the owner on **Shop settings** (`/settings`). It is counted per sale, not per adjustment (§8.2).
- A wrong PIN typed for a real manager, when authorising something, is on the audit log with the manager's name. The PIN typed is never recorded.
- `npm run add-user -- "Name" role` asks for the PIN twice without showing it. A PIN on the command line is refused, because the shell keeps a history of it.

### 8.10 Shift cash-up

At the end of a shift: count the cash, type the number. The system shows expected versus counted and the variance, and stores it.

Over a month this tells you which shifts consistently balance and which do not — quietly, without accusing anyone of anything.

**As built** (step by step in [the cash-up procedure](procedures/cash-up.md)):
- **Blind count.** A cashier types what they counted and never sees what was expected. A manager or owner sees expected, counted and the difference, and reaches any past cash-up from its line on the audit log.
- **Card machine total.** The day's total from the card machine is typed in too (0 if none), and compared with card sales less returns put back on the card.
- **Cash to the safe.** Taken out during the day, counted in front of a manager or owner who types their PIN; it must be someone other than the person signed in. Drops come off the cash expected at cash-up.
- **Account payments.** Cash paid on a credit account during the shift is added to the cash expected.
- **Who did what.** For each person on the shift: sales, voids allowed, returns, round-downs, discounts and giveaways, prices changed at the till, lines taken off a sale (or lowered in quantity), and sales cleared. Taking a line off and clearing a sale are written to the audit log for this reason; scanning, taking the cash and removing the line is the classic way a till is skimmed.
- There is no "no sale" (open drawer) button, so there is nothing to count for it.

### 8.11 Reports

**As built** (tabs at the top of **Day's figures**):
- **Daily (`/report`)** — sales total, split by cash / card / EFT / credit; adjustments by type; cash-up variance; top sellers.
- **Weekly, monthly & custom period (`/report/period`)** — 7-day, 30-day, or custom date range showing sales total, refunds, gross profit & margin on costed items, credit issued vs collected, supplier spend, payment and adjustment splits, daily sales trend, top sellers, and slow-moving stock.
- **Price change log (`/report/prices`)** — chronological shop-wide history of shelf price changes (old price, new price, who, Johannesburg timestamp).
- **Standing** — debtors ageing (`/credit`), low stock (`/stock/low`), and <10% margin-squeeze alerts (`/purchases`).

### 8.12 Remote dashboard

Read-only, on the owner's phone. Shows: today's takings, payment split, adjustments made and by whom, outstanding credit and who is overdue, low stock, and whether the till has synced recently.

**It cannot change anything.** If the phone is lost, nothing in the shop is at risk.

### 8.13 Backups

| Layer | Frequency | Where |
|---|---|---|
| SQLite WAL checkpoint | Continuous | Shop PC |
| Local snapshot | Hourly during trading | Second folder on the PC |
| USB drive copy | At least weekly (the health light goes red after 7 days) | Physical drive at the shop |
| Encrypted cloud snapshot | Daily, plus on demand | Cloudflare R2 |

**A backup that has never been restored is not a backup.** Once a month, restore the cloud snapshot onto a different machine and confirm yesterday's sales are in it. Put it in the calendar.

**As built:**
- **Hourly snapshots** go to the `backups` folder while the till is open (SQLite `VACUUM INTO`, safe while selling). With `BACKUP_PASSPHRASE` (at least 12 characters) set in `.env`, each one is sealed exactly like a USB copy and saved as `.db.enc`; restore asks for that passphrase. Without it the snapshot is still taken, unsealed, and the health light stays red until the passphrase is set. The owner sets it on the first-run setup page or under **Hourly backups** on the **USB backup** screen; the till writes it into `.env` and uses it from the next snapshot, without a restart. It can be set there only once: changing it later means editing `.env` by hand, because older backups still need the old one. Snapshots taken before sealing was switched on stay on disk unsealed until someone removes them, and the light stays red until then. A till with nobody set up on it yet takes no snapshot at all: it has nothing to lose and no passphrase to seal with. The first-run setup page takes the first one, sealed, as soon as the owner and passphrase exist.
- **USB copy**: the owner's **USB backup** screen writes one file to `spaza-backups` on the drive, sealed with AES-256-GCM under a key made from the owner's passphrase (scrypt). The passphrase is at least 12 characters and is never stored: a lost passphrase means those copies cannot be opened. A wrong passphrase or a damaged file is refused, never restored. Target: at least weekly; the health light goes red after seven days.
- **Restore**: `npm run restore-db <file>` with the till closed. It checks the backup is sound before touching anything, keeps a `before-restore` copy of what it replaces (sealed as `.db.enc` when `BACKUP_PASSPHRASE` is set), and asks for the passphrase for a USB copy. The monthly restore test is in the [incident plan](procedures/incident-plan.md).
- **Not yet built:** the encrypted cloud snapshot (Phase 6). Until then the USB copy is the only one that leaves the building.
- **At rest on the PC** the database is protected by Windows BitLocker / Device encryption, not by the till ([checklist](procedures/pc-and-network-checklist.md)).

### 8.14 Health light

A dot on the till's top bar: green **All fine** or red **Check the till**, leading to a page that says what is wrong and what to do. All checks read this PC only, so it works offline:

| Check | Red when |
|---|---|
| Backup | The newest hourly backup is more than 2 hours old, there is none, the last one failed, or any unsealed backup is still in the folder |
| USB copy | No USB copy in the last 7 days |
| Disk space | Under 1 GB free |
| Clock | The PC clock is more than 10 minutes behind something already recorded, e.g. after a flat motherboard battery |

The printer is not checked: receipts print through the browser, so the till cannot see the printer.

---

## 9. Building the catalogue

500–800 products is where this project will succeed or fail. More POS projects die in data entry than in development.

**Do not try to enter everything before going live.** At a realistic 45 seconds per product that is ten hours of tedious work, and it will be abandoned somewhere around product 200.

| Stage | What | Effort |
|---|---|---|
| Seed | Enter the ~150 fastest-moving lines — bread, milk, cooldrinks, cigarettes, maize meal, whatever sells daily. **Include everything with no barcode**, since there is no fallback for those. | ~2 hours |
| Go live | Those 150 lines cover the large majority of transactions on a normal day | — |
| Learn | Unknown barcode scanned → 15-second popup → sale continues | Zero extra |
| Complete | After 3–4 weeks of trading, the catalogue has built itself | — |

The system learns the shop while the shop keeps trading.

**Optional accelerator:** on scanning an unknown barcode, attempt a lookup against a public product database to pre-fill the name. Coverage of South African products is patchy, so this must be treated as a convenience only — never a dependency, and it must fail silently when offline.

---

## 10. Screens

```
PIN login
   │
   ├── TILL ─────────── the default screen, 95% of the day
   │      ├── Scan / tile grid / search
   │      ├── Cart
   │      ├── Payment (cash / card / EFT / credit / split)
   │      ├── Adjustments (round / discount / giveaway)
   │      └── Receipt
   │
   ├── CREDIT
   │      ├── Customer list with balances
   │      ├── Customer detail + history
   │      ├── Take payment
   │      └── Statements
   │
   ├── PRODUCTS
   │      ├── List / search
   │      ├── Add / edit
   │      └── Tile grid layout editor
   │
   ├── PURCHASES
   │      ├── Capture supplier invoice
   │      ├── Suggested prices
   │      └── Purchase history
   │
   ├── STOCK
   │      ├── Levels + low stock
   │      ├── Stock take
   │      └── Write-offs
   │
   ├── REPORTS
   │      ├── Daily / weekly / monthly
   │      └── Debtors ageing
   │
   └── SETTINGS  (owner only)
          ├── Shop details
          ├── Users
          ├── Categories + markups
          └── Printer
```

The till is the home screen. A cashier should never need to leave it.

---

## 11. Language handling

Three languages: English, Gujarati, Hindi. Built in from the start — retrofitting internationalisation is painful.

- Language is a per-user setting, applied at login
- All UI strings live in translation files, never hardcoded
- Product names can carry Gujarati (`name_gu`) and Hindi (`name_hi`) variants alongside English (editable under **More options** on the product form)
- Local/system Devanagari and Gujarati fonts are included in `public/style.css` — nothing is loaded from the web
- **Receipts stay in English** — they are tax documents

**Decided and built:** Both native script **and** romanised text are supported (`en`, `gu`, `gu-Latn`, `hi`, `hi-Latn`). The language defaults from the browser's `Accept-Language` header before sign-in and on first-time `/setup`, is saved per user on `users.language`, and can be changed anytime on **More → Change my PIN** or the owner's **People** screen.

---

## 12. Costs

### Recurring

| Item | Service | Monthly |
|---|---|---|
| Application and database | Shop PC | **R0** |
| Encrypted backups | Cloudflare R2 free tier (10 GB) | **R0** |
| Remote dashboard | Cloudflare Workers + D1 free tier | **R0** |
| Secure remote access | Tailscale Personal (free, up to 6 users) | **R0** |
| Domain name *(optional)* | .co.za | ~R15 |
| **Total software cost** | | **R0 – R15** |

The database will be well under 200 MB even after several years. The free tiers are not a trial; they are permanent and generous.

For comparison, commercial POS subscriptions run roughly R300–R900 per month per till, indefinitely.

### Card transaction fees

The only meaningful ongoing cost, and it exists regardless of this project. Roughly 2.5%–3% depending on provider and volume. Instant EFT rails such as Ozow and PayShap run cheaper at around 1.5%–2% with no chargeback risk, which is worth reviewing given EFT is already accepted.

### Once-off

Hardware is being sourced separately. The UPS is the only item that should not be economised on.

---

## 13. Build roadmap

| Phase | Deliverable | Done when |
|---|---|---|
| **0. Foundation** | Repo, schema, migrations, PIN login, settings, printer test | A test receipt prints |
| **1. Catalogue** | Product CRUD, barcodes, categories, tile grid, quick-add. Seed 150 products. | 150 products scan correctly |
| **2. Till** | Cart, scan/tile/search, cash + card + EFT, adjustments, receipt, cash-up | A full day can be sold on it |
| **3. Credit** | Customers, charge to account, take payment, balances, statements | ▶ **GO LIVE** — the paper book can be retired |
| **4. Purchases** | Supplier invoices, pack sizes, cost calculation, price suggestions, margin alerts, stock in | One real supplier invoice captured end to end |
| **5. Reports** | Daily / weekly / monthly, debtors ageing, adjustment breakdown | Owner uses it instead of asking |
| **6. Cloud** | Backups to R2, sync, phone dashboard, Tailscale | Yesterday's sales visible from home |
| **7. Tax** | Not used. The shop does not charge or show it | — |
| **8. Hardening** | Restore test, staff training, documentation, parallel run | Two weeks with no data loss |

**Go-live is at the end of Phase 3, not Phase 8.** Credit is how this shop trades — a till that cannot handle it is not usable. Everything after Phase 3 is built while the system is already in daily use.

**Run in parallel for two weeks.** Keep the paper book going alongside the system. Compare them every evening. Only retire the book once they match for ten consecutive days. This is not a lack of confidence in the software; it is what every sensible business does during a system changeover.

---

## 14. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Catalogue data entry is abandoned halfway | High | Seed only 150; let the rest build organically during trading |
| Staff reject the system and revert to the book | High | Ten-minute training, PIN not password, parallel run, involve them early |
| Power event corrupts the database | High | UPS, SQLite WAL, hourly snapshots, tested restores |
| PC is stolen, burnt or dies | High | Daily encrypted offsite backup; documented one-hour recovery procedure. Today: encrypted USB copy at least weekly, BitLocker on the PC, [incident plan](procedures/incident-plan.md) |
| Cash or stock goes missing without a trace | High | Own PINs, blind cash-up, witnessed drops, card total check, who-did-what, audit log |
| Customer information leaks (POPIA) | Medium | BitLocker, encrypted USB copies, loopback-only app, [POPIA basics](procedures/popia-basics.md) |
| A tax field coming back onto a screen | Low | The shop does not use one. Leave the old database columns alone |
| Scope creep — the build never finishes | High | Ship at Phase 3. Resist every feature that is not on this document. |
| Only one person can fix it | Medium | Written documentation, clean commits, README that a stranger could follow |
| Card surcharge turns out to be non-compliant | Resolved | No surcharge: it is prohibited, and the till never adds one |

The last one on the list deserves emphasis. **The most likely cause of failure is not a technical problem — it is building for eleven months and never going live.** The phase structure exists specifically to prevent that.

---

## 15. Open questions

All original pre-build questions have been answered and implemented:

1. Should Gujarati and Hindi appear in native script or romanised? **Answered: both.** Users pick `en`, `gu` (native), `gu-Latn` (romanised), `hi` (native), or `hi-Latn` (romanised) on first-time setup or in their account settings, with browser `Accept-Language` used before sign-in.
2. Is the 3% card surcharge permitted under the current card provider's agreement? **Answered: no.** Surcharging is prohibited, so the till does not add one.
3. Do staff or family take stock for personal use? **Answered: yes.** Recorded as `PERSONAL` stock movements, separate from `WASTE` and `GIVEAWAY`.
4. Are any goods sold by weight? **Answered: yes.** Supported in integer grams (`WEIGHT`, priced per kg).
5. Are single cigarettes ("loosies") or other broken-pack items sold? **Answered: yes.** One-level-deep parent/child pack links plus atomic **Open packs** (`BREAK_PACK`) on Stock.
6. Who is allowed to authorise a discount, and above what amount should a manager PIN be required? **Answered:** manager or owner, default R20.00 per sale, configurable in **Shop settings** (`adjustment_threshold_cents`).
7. How many people work the till, and how many at once? **Answered:** one till PC with per-user sessions/carts, shared held sales, and per-person PINs.

---

## 16. What success looks like

Twelve months from now:

- The paper book is gone
- The owner can see the day's takings from anywhere
- Nobody has to calculate a markup by hand
- The shop knows what it actually makes on every product
- A supplier price increase gets noticed the same week
- Debtors are visible, aged and chased
- If the computer is stolen, everything is back within an hour
- Software cost for the year: under R200

And a system that a stranger could pick up, read this document, and continue.

---

## 17. Procedures

The software is only half of the controls. These are the other half, written for the people in the shop:

| Document | For | What it covers |
|---|---|---|
| [Cash-up procedure](procedures/cash-up.md) | Cashiers and managers | Two-person float count, cash to the safe, blind cash-up, card machine total, what a difference means |
| [Till cheat sheet](procedures/cashier-cheat-sheet.md) | Cashiers | One page by the till: every common task in one line |
| [Incident plan](procedures/incident-plan.md) | Owner | Till down, power cut, red light, PC lost, damaged database, leaked PIN, missing money, lost USB, POPIA breach, monthly restore test |
| [PC and network checklist](procedures/pc-and-network-checklist.md) | Owner / developer | Setting up the PC, BitLocker, Windows, separate Wi-Fi, firewall, backups, PINs; monthly ticks |
| [POPIA basics](procedures/popia-basics.md) | Owner | What personal information the till holds, the shop's duties, the Information Officer, retention, breaches |

---

*This specification is a working document. It should be updated as decisions are made, not left to go stale.*