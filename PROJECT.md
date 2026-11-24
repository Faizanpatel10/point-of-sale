# Spaza POS

A point-of-sale system for a single shop. It runs on one PC in the shop and handles real money and real customer debt every day. The shop does not charge or show VAT. It must work with the internet disconnected and survive a power cut mid-sale. Built by one developer who is learning; not for resale.

The rules that govern every change are in [CLAUDE.md](CLAUDE.md). The full specification is [docs/POS-System-Specification.md](docs/POS-System-Specification.md).

## Phases

Go-live is at the end of Phase 3 — credit is how this shop trades, so a till without it is not usable. Everything after Phase 3 is built while the shop is already using the system.

| # | Name | Status | Plan |
|---|---|---|---|
| 0 | Foundation | Complete — verified offline 2026-08-01 | [docs/plans/2026-08-01-phase-0-foundation.md](docs/plans/2026-08-01-phase-0-foundation.md) |
| 1 | Catalogue | Code complete (including Categories & default markups at `/settings/categories`, pack links, and optional Gujarati/Hindi product names). Seeding 150 real products and hardware checks are the shopkeeper's to do. | [docs/plans/2026-08-01-phase-1-catalogue.md](docs/plans/2026-08-01-phase-1-catalogue.md) |
| 2 | Till | Code complete (including unified button & two-tier navigation layout, past-sales date filter, configurable manager PIN threshold, and Johannesburg shop timestamps). | [docs/plans/2026-08-02-phase-2-till.md](docs/plans/2026-08-02-phase-2-till.md) |
| 3 | Credit | Code complete — **go-live** once the live-PC checks in [docs/test-plan.md](docs/test-plan.md) pass and the two-week parallel run with the paper book is done | not written |
| 4 | Purchases | Code complete: supplier invoice capture (`/purchases`), automatic `PURCHASE` stock movements, integer-cent unit cost from pack size, category markup suggestions, <10% margin-squeeze alerts, and atomic `Open packs` break-pack action on Stock | not written |
| 5 | Reports | Code complete: daily report (`/report`), weekly/monthly/custom period reports (`/report/period` — gross profit & margin, credit issued vs collected, supplier spend, daily trend, slow-moving stock), debtors ageing, and price-change log (`/report/prices`) | not written |
| 6 | Cloud | Not started. Sealed hourly backups and weekly encrypted USB copies stand in for now | not written |
| 7 | VAT | Not used. The shop does not charge or show it. The old columns stay in the database | not written |
| 8 | Hardening | Partly built: assisted install and private-repo push (`scripts/deploy_setup.py`), automated E2E Python verification (`scripts/e2e_setup.py`), multi-language support (English, Gujarati native & romanised, Hindi native & romanised), restore tool, manual test plan, shop procedures | not written |

## Where things live

| Path | What |
|---|---|
| `src/lib/` | Everything that is not HTTP: money and weight arithmetic, `vat.js`, the cart and sales, credit, stock, purchases, reports, shifts, backups and restore, sessions and PINs, locales, the health light |
| `src/routes/` | Express routers, one file per area (`/till`, `/sales`, `/credit`, `/products`, `/prices`, `/stock`, `/purchases`, `/report`, `/settings`, `/users`, `/account`, `/audit`, `/backup`, `/checks`, `/setup`) |
| `src/server.js` | `createApp(db)`, per-request language resolution, and the boot block that reads `.env` |
| `views/` | EJS templates, grouped by area |
| `locales/` | User-facing strings: `en.json`, `gu.json` (Gujarati native), `gu-Latn.json` (Gujarati romanised), `hi.json` (Hindi native), `hi-Latn.json` (Hindi romanised). Receipts always print in English. |
| `migrations/` | Numbered, forward-only SQL (`001`–`030`). Never edit one that has run in the shop. |
| `test/` | `node:test`, one file per module (837 automated tests) |
| `scripts/` | Maintenance & automation scripts (`add-user.mjs`, `backup-db.mjs`, `restore-db.mjs`, `import-products.mjs`, `install-autostart.mjs`, `start-till.cmd`, `e2e_setup.py`, and `deploy_setup.py`) |
| `docs/` | The specification, phase plans, test plan, testing script, and shop procedures |
| `data/` | The SQLite database. Gitignored — it is the shop's real data. |
| `backups/` | Hourly backups while the till runs, and `npm run backup-db`. Sealed as `.db.enc` when `BACKUP_PASSPHRASE` is set. Gitignored. |
| `scratch/` | Throwaway verification scripts. Gitignored. Nothing here is ever depended on. |

## Decisions made

**Money is integer cents, everywhere.** No floats, no `parseFloat`. Converted to rands only when displayed or printed. A rounding error that appears once per thousand sales is undetectable in testing and catastrophic in a shop.

**Weight is integer grams.** A weighed product's price is cents per kilogram, and the line total is computed with integer arithmetic rounded half up.

**Products are deactivated, never deleted.** A deleted row breaks every past sale that referenced it. A deactivated product keeps its barcode, so a rescan finds it and offers to bring it back rather than creating a duplicate.

**Stock is the sum of `stock_movements`, never a column.** This is what lets the shopkeeper ask "why does the system think I have 12 loaves?" and get an answer. Editing a stock number would destroy that.

**The shop does not charge or show VAT.** Nothing on a screen or a receipt mentions it, and a sale of any size is paid without a tax invoice. The old database columns are still there; new products store `ZER` so those rows stay valid. `src/lib/vat.js` is unused.

**Pack breaking is one level deep.** A carton and the single sold out of it are two linked product rows joined by `parent_product_id` and `units_per_parent`. The depth limit is enforced from both ends: a pack that is already a broken unit cannot be a parent, and a product that already has children cannot become one. Opening packs (`Open packs` on Stock) records both `BREAK_PACK` movements atomically in one transaction.

**Multi-language with English receipts.** Every user chooses their UI language (`en`, `gu`, `gu-Latn`, `hi`, `hi-Latn`) during first-time setup, on **More → Change my PIN**, or via the owner's **People** screen. Before sign-in, the browser's `Accept-Language` header selects the default language. Receipts always remain English.

## How to run it

### Option 1: Assisted install, deployment config, and private repo (Python 3 stdlib)

On a new PC this installs Node dependencies, asks you for the deployment settings, and can push the code — including `docs/` — to a private GitHub repo. It never invents the backup passphrase, shop name, owner, or PIN. `.env`, `data/`, and `backups/` are not pushed.

```bash
python3 scripts/deploy_setup.py
# or
npm run deploy-setup
```

On a terminal it asks for `PORT`, `DB_PATH`, and `BACKUP_PASSPHRASE` (typed twice, not shown), then asks whether to push. You still open the till and finish first-run `/setup` yourself (shop name, owner, PIN, language). If GitHub is not logged in, the script stops and tells you to run `gh auth login -h github.com -s repo` yourself. It will not create or push to a public repo, and it will not commit for you.

Non-interactive check of the same steps, with no install and no network:

```bash
python3 scripts/deploy_setup.py \
  --non-interactive \
  --dir ./scratch/deploy-check \
  --passphrase "fresh bread at dawn 2026" \
  --skip-install \
  --push \
  --dry-run
```

### Option 2: Automated E2E setup & verification (Python 3 stdlib)

Runs `npm install` if needed, prepares `.env` and folders, starts the till, drives first-run `/setup`, and optionally executes a full multi-phase E2E verification across setup, categories, products, supplier invoices, break-pack, sales, credit, reports, multi-language switching, cash-up, audit, and health checks:

```bash
# Run a full isolated E2E setup & verification in a temporary directory:
python3 scripts/e2e_setup.py --verify
# (or via npm)
npm run e2e-setup -- --verify

# Set up a specific folder and keep the till running:
python3 scripts/e2e_setup.py \
  --dir ./scratch/my-shop \
  --port 3001 \
  --shop-name "Corner Shop" \
  --owner "Ayesha" \
  --pin 4826 \
  --passphrase "fresh bread at dawn 2026" \
  --language en \
  --serve
```

### Option 3: Manual setup

```bash
npm install
cp .env.example .env     # PORT, DB_PATH, BACKUP_PASSPHRASE; .env is gitignored
npm start                # http://127.0.0.1:3000 — opens first-run /setup if no users exist
npm test                 # node:test, full automated suite
npm run add-user -- "Ayesha" owner   # CLI alternative: asks for PIN hidden, never on command line
npm run backup-db        # writes backups/pos-YYYY-MM-DD-HHmm.db.enc (or .db with no passphrase)
npm run restore-db <file>  # with the till closed; asks for the passphrase of a sealed file
```

`.env` is required — `src/server.js` reads `PORT` and `DB_PATH` from it and neither has a default. Copy `.env.example`, which holds the values used in development. Set `BACKUP_PASSPHRASE` to at least 12 characters (either on the first-run `/setup` screen, on **USB backup → Hourly backups**, or directly in `.env`) and keep a copy off the PC: without it the backups are not sealed and the health light stays red; with it lost, no sealed backup can be restored.

Migrations run automatically on start. The database is created if it is missing. On a brand-new database with no users, opening `http://127.0.0.1:3000` redirects to `/setup` to create the owner account, optional shop name, UI language, and backup passphrase.
