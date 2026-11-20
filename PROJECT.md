# Spaza POS

A point-of-sale system for a single shop. It runs on one PC in the shop and handles real money and real customer debt every day. The shop does not charge or show VAT. It must work with the internet disconnected and survive a power cut mid-sale. Built by one developer who is learning; not for resale.

The rules that govern every change are in [CLAUDE.md](CLAUDE.md). The full specification is [docs/POS-System-Specification.md](docs/POS-System-Specification.md).

## Phases

Go-live is at the end of Phase 3 — credit is how this shop trades, so a till without it is not usable. Everything after Phase 3 is built while the shop is already using the system.

| # | Name | Status | Plan |
|---|---|---|---|
| 0 | Foundation | Complete — verified offline 2026-08-01 | [docs/plans/2026-08-01-phase-0-foundation.md](docs/plans/2026-08-01-phase-0-foundation.md) |
| 1 | Catalogue | Code complete. Seeding 150 real products and the data-dependent done checks are outstanding, and are the shopkeeper's to do. | [docs/plans/2026-08-01-phase-1-catalogue.md](docs/plans/2026-08-01-phase-1-catalogue.md) |
| 2 | Till | Code complete. The manual checks in [docs/test-plan.md](docs/test-plan.md) are outstanding. | [docs/plans/2026-08-02-phase-2-till.md](docs/plans/2026-08-02-phase-2-till.md) |
| 3 | Credit | Code complete — **go-live** once the manual checks pass and the two-week parallel run with the paper book is done | not written |
| 4 | Purchases | Partly built: receiving stock, pack links, suggested price from the category markup. Supplier invoice capture is not started | not written |
| 5 | Reports | Partly built: the daily report and debtors ageing. Weekly and monthly are not started | not written |
| 6 | Cloud | Not started. Hourly sealed backups and the USB copy stand in for now | not written |
| 7 | VAT | Not used. The shop does not charge or show it. The old columns stay in the database | not written |
| 8 | Hardening | Partly built: restore tool, manual test plan, shop procedures | not written |

## Where things live

| Path | What |
|---|---|
| `src/lib/` | Everything that is not HTTP: money and weight arithmetic, `vat.js`, the cart and sales, credit, stock, shifts, backups and restore, sessions and PINs, the health light |
| `src/routes/` | Express routers, one file per area |
| `src/server.js` | `createApp(db)`, and the boot block that reads `.env` |
| `views/` | EJS templates, grouped by area |
| `locales/` | Every user-facing string. Never hardcode one in a template. |
| `migrations/` | Numbered, forward-only SQL. Never edit one that has run in the shop. |
| `test/` | `node:test`, one file per module |
| `scripts/` | Maintenance commands invoked through npm, e.g. `backup-db` |
| `docs/` | The specification and the phase plans |
| `data/` | The SQLite database. Gitignored — it is the shop's real data. |
| `backups/` | Hourly backups while the till runs, and `npm run backup-db`. Sealed as `.db.enc` when `BACKUP_PASSPHRASE` is set. Gitignored. |
| `scratch/` | Throwaway verification scripts. Gitignored. Nothing here is ever depended on. |

## Decisions made

**Money is integer cents, everywhere.** No floats, no `parseFloat`. Converted to rands only when displayed or printed. A rounding error that appears once per thousand sales is undetectable in testing and catastrophic in a shop.

**Weight is integer grams.** A weighed product's price is cents per kilogram, and the line total is computed with integer arithmetic rounded half up.

**Products are deactivated, never deleted.** A deleted row breaks every past sale that referenced it. A deactivated product keeps its barcode, so a rescan finds it and offers to bring it back rather than creating a duplicate.

**Stock is the sum of `stock_movements`, never a column.** This is what lets the shopkeeper ask "why does the system think I have 12 loaves?" and get an answer. Editing a stock number would destroy that.

**The shop does not charge or show VAT.** Nothing on a screen or a receipt mentions it, and a sale of any size is paid without a tax invoice. The old database columns are still there; new products store `ZER` so those rows stay valid. `src/lib/vat.js` is unused.

**Pack breaking is one level deep.** A carton and the single sold out of it are two linked product rows joined by `parent_product_id` and `units_per_parent`. The depth limit is enforced from both ends: a pack that is already a broken unit cannot be a parent, and a product that already has children cannot become one.

## How to run it

```
npm install
cp .env.example .env     # PORT, DB_PATH, BACKUP_PASSPHRASE; .env is gitignored
npm run add-user -- "Ayesha" owner   # asks for the PIN, never on the command line
npm run dev              # http://localhost:3000
npm test                 # node:test, no watch mode
npm run backup-db        # writes backups/pos-YYYY-MM-DD-HHmm.db.enc (or .db with no passphrase)
npm run restore-db <file>  # with the till closed; asks for the passphrase of a sealed file
```

`.env` is required — `src/server.js` reads `PORT` and `DB_PATH` from it and neither has a default. Copy `.env.example`, which holds the values used in development. Set `BACKUP_PASSPHRASE` to at least 12 characters and keep a copy off the PC: without it the backups are not sealed and the health light stays red; with it lost, no sealed backup can be restored.

Migrations run automatically on start. The database is created if it is missing.

The `users` table is empty on a new database, so the sign-in screen has nobody to sign in as until someone is added with `npm run add-user`. The script rather than a migration, so no working PIN is ever in the repository.
