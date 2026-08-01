# Phase 1: Catalogue — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read `CLAUDE.md` before starting.

**Goal:** A product catalogue the shop can actually load 150 lines into, where every barcode scans to the right product at the right price with the right VAT code — and nothing else built.

**Done when:** 150 real products are in the database and each one scans correctly.

**Architecture:** Same single process as Phase 0. EJS pages served by the existing Express app, reading and writing the local SQLite file through the existing `openDatabase`. No new dependencies. No network calls anywhere.

**Builds on Phase 0:** `src/lib/money.js`, `src/lib/db.js`, `src/lib/migrate.js`, `src/lib/pin.js`, `src/server.js`. Reuse them; do not reimplement.

---

## Decisions taken before writing this plan

Three of the spec's §15 open questions had to be answered first, because each one changes the schema:

| Question | Answer | Consequence |
|---|---|---|
| Goods sold by weight? | **Yes, some** | Quantity cannot be a plain integer count |
| Loosies / broken packs sold? | **Yes** | The unit sold differs from the unit bought |
| Gujarati / Hindi script? | **Deferred** | `name_gu` / `name_hi` exist, stay empty, no fonts bundled yet |

### Quantity is integer thousandths. Always.

The same rule as money, applied to weight. `1.35 kg` is stored as `1350`. A packet of six is stored as `6000`.

```js
// WRONG — the money rule exists for exactly this reason
const qty = 1.35;              // 0.1 + 0.2 problems, now in your stock figures

// RIGHT
const qtyMilli = 1350;         // thousandths of a unit
```

Name variables `_milli` so a mistake is visible on sight. Database columns are `INTEGER`. A weight that silently loses precision is a stock count that never reconciles.

### Pack size means two different things — keep them apart

- `units_per_pack` — how many sellable units come in one purchase pack. A case of 24 Cokes: `24`. A carton of 20 cigarettes sold as loosies: `20`. Used to divide purchase cost, per spec §8.4.
- **Stock is always counted in sellable units**, never in packs. Buying one carton adds 20 units, not 1.

That single rule is what makes loosies work without special cases.

---

## Out of scope for Phase 1

Do not build these here. They belong to the phases that use them:

- The till, cart, or any selling (Phase 2)
- `stock_movements` and live stock levels — **nothing moves stock in Phase 1**, so the table belongs to the phase that first does. Per `CLAUDE.md`, stock is never a column you edit, so `products` gets **no `stock_qty` column**.
- Purchases, supplier invoices, cost recalculation, margin alerts (Phase 4)
- Customers and credit (Phase 3)
- Tile images. Tiles are **text plus a colour** in Phase 1. Picture buttons need file upload and storage; add them when someone asks.
- Product-database barcode lookup (spec §9 "optional accelerator") — a network call, explicitly a convenience, never a dependency

---

## Outstanding from Phase 0

The spec's Phase 0 row (§13) lists **PIN login, settings and a printer test**. The Phase 0 plan scoped those out and they were never built.

- **PIN login — resolved.** It is Task 1 of this plan, built before any catalogue page exists, so no product-editing URL is ever open.
- **Settings UI and printer test — still outstanding.** Neither blocks the catalogue. The printer test belongs with receipts in Phase 2; settings belongs with whatever first needs a configurable value.
- **`users.role` has no database constraint.** SQLite cannot add a `CHECK` to an existing table without rebuilding it, and rebuilding means dropping a table that has already run in a migration. Role is validated in application code for now; the constraint is a forward-only migration for whenever the table next changes.

---

## Task 1 — PIN login and session

The catalogue is built behind this, not in front of it.

**No new dependency.** Sessions are an in-memory `Map` keyed by a random token in a cookie — this is one process on one PC. A server restart logs everyone out, which costs a cashier four digits. `express-session` and a session store are not worth their weight here.

- [ ] Failing test: `POST /login` with a correct name and PIN returns a session cookie
- [ ] Watch it fail, implement `src/lib/session.js` and the route using the existing `verifyPin`, watch it pass, commit
- [ ] Failing test: `POST /login` with a wrong PIN sets no cookie and re-renders with an error
- [ ] Failing test: the error message does not reveal whether the *name* or the *PIN* was wrong
- [ ] Failing test: `GET /products` without a session redirects to `/login`
- [ ] Failing test: `GET /products` with a valid session returns 200
- [ ] Failing test: `POST /logout` invalidates the session; reusing the old cookie redirects to `/login`
- [ ] Each: watch it fail, watch it pass, commit
- [ ] Add a `create-user` script that reads the PIN from **stdin, never argv**, so it cannot land in shell history

**Verify:** `npm test` passes. Create a user with the script, log in through the browser, confirm `/products` is unreachable when logged out.

**Never log the PIN, the session token, or the hash.** Not at any log level, not in an error message.

---

## Task 2 — Migration 002: categories, products, barcodes

- [ ] Write a failing test: after migrating, `categories`, `products` and `product_barcodes` exist with their expected columns
- [ ] Watch it fail
- [ ] Create `migrations/002_catalogue.sql`:
  - `categories` — `id INTEGER PRIMARY KEY`, `name TEXT NOT NULL UNIQUE`, `default_markup_pct INTEGER NOT NULL DEFAULT 0`
  - `products` — `id INTEGER PRIMARY KEY`, `name TEXT NOT NULL`, `name_gu TEXT`, `name_hi TEXT`, `category_id INTEGER REFERENCES categories(id)`, `unit_of_measure TEXT NOT NULL DEFAULT 'each'`, `units_per_pack INTEGER NOT NULL DEFAULT 1`, `cost_per_unit_cents INTEGER`, `selling_price_cents INTEGER NOT NULL`, `vat_code TEXT NOT NULL`, `reorder_level_milli INTEGER`, `tile_position INTEGER`, `tile_colour TEXT`, `active INTEGER NOT NULL DEFAULT 1`
  - `product_barcodes` — `id INTEGER PRIMARY KEY`, `product_id INTEGER NOT NULL REFERENCES products(id)`, `barcode TEXT NOT NULL UNIQUE`
- [ ] Add `CHECK (vat_code IN ('STD','ZER','EXE'))` and `CHECK (unit_of_measure IN ('each','kg'))`
- [ ] Watch it pass, commit

**Verify:** `npm test` passes. Migration runs twice with no error (the Phase 0 runner already guarantees this — prove it, don't assume it).

**Why `UNIQUE` on barcode:** two products sharing a barcode means the till picks one at random. Let the database refuse.

**Why a `CHECK` on `vat_code`:** a typo'd VAT code is a SARS problem, not a display bug. Getting it wrong has legal consequences (spec §8.6).

---

## Task 3 — Quantity module (TDD)

Mirrors `money.js`. All values are **integer thousandths**. No floats in this file.

- [ ] Create `test/quantity.test.js`
- [ ] Write a failing test: `parseQuantity("1.35")` returns `1350`
- [ ] Run `npm test`. **Watch it fail.** Confirm it fails because the function doesn't exist, not because of a typo.
- [ ] Create `src/lib/quantity.js`, minimal code to pass
- [ ] Watch it pass, commit

Then the same five-step cycle for each of these:

- [ ] `parseQuantity("2")` returns `2000`
- [ ] `parseQuantity("0.5")` returns `500`
- [ ] `parseQuantity("1.005")` returns `1005` (three decimals is the limit)
- [ ] `parseQuantity("1.0005")` throws (finer than a thousandth)
- [ ] `parseQuantity("abc")` throws
- [ ] `parseQuantity("-1")` throws (negative quantity is not a thing you can sell)
- [ ] `formatQuantity(1350, 'kg')` returns `"1.35 kg"`
- [ ] `formatQuantity(6000, 'each')` returns `"6"` (whole units show no decimals)
- [ ] `formatQuantity(500, 'kg')` returns `"0.5 kg"`

**Verify:** `npm test` shows all quantity tests passing, zero failures.

**Do not** add quantity × price here. That produces a line total, which belongs to the till in Phase 2.

---

## Task 4 — Category repository (TDD)

- [ ] Failing test: `createCategory(db, { name: 'Bread', defaultMarkupPct: 25 })` returns an id, and the row reads back
- [ ] Watch it fail, implement in `src/lib/categories.js`, watch it pass, commit
- [ ] Failing test: two categories with the same name is rejected
- [ ] Watch it fail, watch it pass, commit
- [ ] Failing test: `listCategories(db)` returns them ordered by name
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes. Parameterised queries only — no string-concatenated SQL.

---

## Task 5 — Product repository (TDD)

- [ ] Failing test: `createProduct(db, {...})` with name, price, VAT code and category returns an id and reads back with every field intact
- [ ] Watch it fail, implement in `src/lib/products.js`, watch it pass, commit
- [ ] Failing test: a product with `vat_code: 'XXX'` is rejected
- [ ] Failing test: a product with a negative `selling_price_cents` is rejected
- [ ] Failing test: `updateProduct` changes the selling price and leaves other fields untouched
- [ ] Failing test: `deactivateProduct` sets `active = 0` and the row still exists
- [ ] Each: watch it fail, watch it pass, commit

**Verify:** `npm test` passes.

**Never delete a product.** It may appear on a past sale. Deactivate it.

---

## Task 6 — Barcode lookup (TDD)

This is the function the whole phase is judged on — 150 products scanning correctly means this working 150 times.

- [ ] Failing test: `addBarcode(db, productId, '6001234567890')` then `findByBarcode(db, '6001234567890')` returns that product
- [ ] Watch it fail, implement, watch it pass, commit
- [ ] Failing test: `findByBarcode` returns `undefined` for an unknown barcode (it must not throw — the till shows the quick-add box instead)
- [ ] Failing test: one product can hold two barcodes and both find it
- [ ] Failing test: the same barcode on two products is rejected
- [ ] Failing test: an inactive product is not returned by `findByBarcode`
- [ ] Each: watch it fail, watch it pass, commit

**Verify:** `npm test` passes.

---

## Task 7 — Product list and search page

- [ ] Failing test: `GET /products` returns 200 and the page contains a product created in the test
- [ ] Watch it fail
- [ ] Create `views/products/list.ejs` and the route, reusing the app factory in `src/server.js`
- [ ] Watch it pass, commit
- [ ] Failing test: `GET /products?q=bre` returns products matching "bre" and excludes non-matching ones
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes. `npm run dev`, open `/products`, see the list.

**All user-facing strings go in translation files** (`CLAUDE.md`). Set that structure up here, on the first page that has any — English only for now.

---

## Task 8 — Add and edit product form

- [ ] Failing test: `POST /products` with valid fields creates the product and redirects
- [ ] Watch it fail, build `views/products/form.ejs` and the routes, watch it pass, commit
- [ ] Failing test: `POST /products` with a bad VAT code re-renders the form with an error and creates nothing
- [ ] Failing test: prices are entered as rands (`"12.50"`) and stored as cents (`1250`) — via `parseRands`, never a new parser
- [ ] Failing test: `POST /products/:id` edits an existing product
- [ ] Each: watch it fail, watch it pass, commit

**Verify:** `npm test` passes. Add a product through the browser, confirm the price in the database is integer cents.

---

## Task 9 — Quick-add

The fifteen-second box from spec §9. Name, cost, selling price, VAT code — nothing else.

- [ ] Failing test: `POST /products/quick` with a barcode, name and price creates the product **and** its barcode in one transaction
- [ ] Watch it fail, implement, watch it pass, commit
- [ ] Failing test: if the barcode insert fails, no product row is left behind (one transaction, per `CLAUDE.md`)
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes. The failure case must leave the database exactly as it was.

**Keep this form to four fields.** Every extra field is a cashier keeping a customer waiting. The full edit form exists for everything else.

---

## Task 10 — Tile grid

For products with no barcode — loose sweets, single cigarettes, bread from a local baker.

- [ ] Failing test: `GET /products/tiles` returns only products with a non-null `tile_position`, ordered by it
- [ ] Watch it fail, implement, watch it pass, commit
- [ ] Failing test: setting a tile position on a product puts it in the grid; clearing it removes it
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes. `npm run dev`, open the tile grid, see the tiles in order.

Text and colour only. No images.

---

## Task 11 — Phase 1 done check

Confirm every line by running it, not by memory:

- [ ] `npm test` — all pass, zero failures
- [ ] `npm run dev` — starts clean, no warnings
- [ ] `git status` — working tree clean
- [ ] `git log --oneline` — a commit per task, messages explain *why*
- [ ] Search the codebase for `parseFloat`, `Number(`, `.toFixed(` — permitted only in `src/lib/money.js` and `src/lib/quantity.js`
- [ ] Search for string-concatenated SQL — every query is parameterised
- [ ] Log out, confirm no catalogue URL is reachable without a session
- [ ] **150 real products entered by the shop**, each with a VAT code
- [ ] Scan-test a sample across the range: barcode → correct product, correct price, correct VAT code
- [ ] **The accountant has reviewed the VAT classifications** (spec §8.6 — legal consequences, not a software judgement)
- [ ] Disconnect the internet, run `npm test` and `npm run dev` — both must work (**the user runs this; it cannot be verified by an agent**)

**Only when all of these pass is Phase 1 complete.**

---

## Rules for this plan

- One task at a time. Do not read ahead and batch.
- Never write implementation code before its failing test has been run and watched.
- Never claim a task is done without running its verify command in the same session.
- Money stays in integer cents. Quantity stays in integer thousandths. The two never mix in one variable.
- If something is unclear, stop and ask. Do not guess.
- If a task seems to need more code than described, say so before writing it.
