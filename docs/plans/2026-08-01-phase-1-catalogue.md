# Phase 1: Catalogue — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans`. Read `CLAUDE.md` first. One task at a time, verification output shown after each.

**Goal:** A product catalogue that handles the three ways this shop sells things, plus the screens to manage it. Seeded with the fastest-moving lines.

**Depends on:** Phase 0 complete. `money.js`, `db.js`, `migrate.js`, `pin.js` all exist and are tested.

**Out of scope:** the till, sales, payments, stock movements, purchases, reports, login screens. Products get created and edited here; they get *sold* in Phase 2.

---

## The three selling modes

Every product is exactly one of these. The mode is a column, not a guess.

| Mode | Example | Identified by | Quantity |
|---|---|---|---|
| `EACH` | Tin of pilchards, 2L Coke | Barcode scan | Whole numbers |
| `WEIGHT` | Tomatoes, mealie meal, spice | Tile tap | Grams (integer) |
| `EACH` (broken from a pack) | Single cigarette | Tile tap | Whole numbers |

**Weight is stored in grams as an integer.** Never kilograms as a float. `0.1 + 0.2` breaks weight exactly as it breaks money. Price for a weight product is stored as **cents per kilogram**.

**Pack breaking** is two linked product rows, not one clever row. "PS 20s" is a normal `EACH` product with a barcode. "PS single" is a separate `EACH` product with no barcode, a `parent_product_id` pointing at the pack, and `units_per_parent = 20`. The operation that converts one into the other is a stock movement and belongs to a later phase — Phase 1 only models the relationship.

---

## Task 1 — Migration 002: categories

- [ ] Failing test: after migrating, `categories` exists with the expected columns
- [ ] Watch it fail
- [ ] Create `migrations/002_categories.sql`:
  - `id INTEGER PRIMARY KEY`
  - `name TEXT NOT NULL UNIQUE`
  - `default_markup_pct INTEGER NOT NULL DEFAULT 25`
  - `active INTEGER NOT NULL DEFAULT 1`
- [ ] Watch it pass, commit

**Verify:** `npm test` passes.

Markup is a whole-number percentage. No decimals — nobody prices at 25.5%.

---

## Task 2 — Migration 003: products

The central table of the whole system. Get it right.

- [ ] Failing test: `products` exists with the expected columns
- [ ] Watch it fail
- [ ] Create `migrations/003_products.sql`:

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY | |
| `name` | TEXT NOT NULL | English |
| `name_gu` | TEXT | Gujarati, nullable |
| `name_hi` | TEXT | Hindi, nullable |
| `category_id` | INTEGER | FK → categories |
| `sell_by` | TEXT NOT NULL | `CHECK (sell_by IN ('EACH','WEIGHT'))` |
| `vat_code` | TEXT NOT NULL | `CHECK (vat_code IN ('STD','ZER','EXE'))` |
| `cost_cents` | INTEGER NOT NULL DEFAULT 0 | per unit, or per kg if WEIGHT |
| `price_cents` | INTEGER NOT NULL | per unit, or per kg if WEIGHT |
| `pack_size` | INTEGER NOT NULL DEFAULT 1 | units per supplier case |
| `parent_product_id` | INTEGER | FK → products, null unless broken from a pack |
| `units_per_parent` | INTEGER | e.g. 20 for a single cigarette |
| `tile_order` | INTEGER | position on the tile grid, null = not on grid |
| `active` | INTEGER NOT NULL DEFAULT 1 | |

**Stock lives in `stock_movements`, not on `products`.** There is deliberately no `stock_qty` and no `reorder_level` column here — stock level is the sum of its movements, per `CLAUDE.md`. A quantity column that nothing maintains drifts from reality and cannot answer "why does the system think I have 12 loaves?". Both arrive with `stock_movements`, in the phase that first moves stock.

- [ ] Watch it pass, commit

Then, each as its own red-green-commit cycle:

- [ ] Inserting `sell_by = 'BANANA'` throws
- [ ] Inserting `vat_code = 'VAT'` throws
- [ ] A product with `parent_product_id` set and `units_per_parent` null throws
- [ ] A product row can reference another product as its parent

**Verify:** `npm test` passes.

**Do not** add `barcode` as a column here. One product can carry several barcodes — that's Task 3.

---

## Task 3 — Migration 004: barcodes

- [ ] Failing test: `product_barcodes` exists, `barcode` is UNIQUE
- [ ] Watch it fail
- [ ] Create `migrations/004_barcodes.sql`:
  - `id INTEGER PRIMARY KEY`
  - `product_id INTEGER NOT NULL` FK → products
  - `barcode TEXT NOT NULL UNIQUE`
- [ ] Watch it pass, commit
- [ ] Failing test: two products cannot share a barcode
- [ ] Watch it fail, watch it pass, commit
- [ ] Failing test: one product can have two barcodes
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes.

**Why a separate table:** the same product often carries a different barcode after a packaging change, and you will scan both for months. One product, many barcodes.

---

## Task 4 — Migration 005: role constraint

Settles the open question from Phase 0.

- [ ] Failing test: inserting a user with `role = 'wizard'` throws
- [ ] Watch it fail
- [ ] Create `migrations/005_user_roles.sql` — rebuild `users` with `CHECK (role IN ('cashier','manager','owner'))`
- [ ] Watch it pass, commit

**Verify:** `npm test` passes. Existing user tests still pass.

SQLite cannot add a CHECK constraint to an existing table. This means create-new, copy, drop-old, rename — inside a transaction. **This migration deletes and recreates a table, so ask before running it.**

---

## Task 5 — Product repository

Plain functions over the database. No ORM, no class hierarchy.

Create `src/lib/products.js`. Each of these is its own red-green-commit cycle:

- [ ] `createProduct(db, fields)` returns the new id
- [ ] `createProduct` rejects a missing `price_cents`
- [ ] `createProduct` rejects `sell_by = 'WEIGHT'` combined with a `parent_product_id` (you cannot break a pack of loose tomatoes)
- [ ] `findByBarcode(db, barcode)` returns the product
- [ ] `findByBarcode` returns null for an unknown barcode
- [ ] `searchByName(db, text)` matches partial, case-insensitive
- [ ] `updateProduct(db, id, fields)` changes only the fields given
- [ ] `deactivateProduct(db, id)` sets `active = 0` and does **not** delete the row
- [ ] `listTiles(db)` returns active products with a `tile_order`, in order

**Verify:** `npm test` passes.

**Products are never deleted.** A deleted product breaks every past sale that referenced it. Deactivate instead — always.

---

## Task 6 — Pack breaking model

- [ ] Failing test: `linkChildProduct(db, childId, parentId, unitsPerParent)` sets both fields
- [ ] Watch it fail, watch it pass, commit
- [ ] Failing test: a child cannot be its own parent
- [ ] Watch it fail, watch it pass, commit
- [ ] Failing test: a child cannot itself have children (one level only)
- [ ] Watch it fail, watch it pass, commit
- [ ] Failing test: `costPerChildUnit(db, childId)` returns parent cost ÷ `units_per_parent`, rounded, in cents
- [ ] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes.

Rounding matters here. A pack costing 4300 cents ÷ 20 = 215 exactly. A pack costing 4295 ÷ 20 = 214.75 — decide the rule, test it, write it down in the code comment.

---

## Task 7 — Weight handling

- [ ] Failing test: `weightLineTotal(pricePerKgCents, grams)` — 3500 c/kg × 1400 g returns 4900
- [ ] Watch it fail, watch it pass, commit
- [ ] `weightLineTotal(3500, 0)` returns 0
- [ ] `weightLineTotal(3500, 1)` returns 4 — check the rounding by hand first: 3.5 c, rounds to 4
- [ ] `weightLineTotal(3500, 999999)` does not overflow
- [ ] `parseWeight("1.4")` returns 1400 grams
- [ ] `parseWeight("0.05")` returns 50
- [ ] `parseWeight("abc")` throws

These belong in `src/lib/weight.js`, beside `money.js`. Same discipline: integers in, integers out.

**Verify:** `npm test` passes.

---

## Task 8 — Product screens

First visible UI. Server-rendered EJS, no frontend framework.

- [ ] `GET /products` — list, searchable, shows name, price, VAT code, category
- [ ] `GET /products/new` — form
- [ ] `POST /products` — creates, redirects to the list
- [ ] `GET /products/:id/edit` — form, prefilled
- [ ] `POST /products/:id` — updates
- [ ] `POST /products/:id/deactivate` — deactivates

Each route gets a test that asserts status code and that the database changed as expected.

Form rules:
- Prices are typed in rands, converted with `parseRands` on submit
- `sell_by` is a radio: "Each" or "By weight"
- `vat_code` is a dropdown: Standard 15% / Zero-rated / Exempt
- If `sell_by = WEIGHT`, the price label reads "Price per kg"

**Verify:** `npm test` passes. `npm run dev`, then create, edit and deactivate a product in the browser.

**Keep it plain.** No CSS framework, no JavaScript beyond what a form needs. This screen is used by you, not by a cashier under pressure.

---

## Task 9 — Quick-add

The mechanism that lets the catalogue build itself during trading.

- [ ] `GET /products/quick-add?barcode=XXX` — minimal form: name, cost, price, VAT code
- [ ] `POST /products/quick-add` — creates the product and its barcode in one transaction
- [ ] Failing test: quick-adding an existing barcode returns the existing product rather than creating a duplicate
- [ ] Failing test: the created product defaults to `sell_by = 'EACH'` and `active = 1`
- [ ] Failing test: quick-adding a barcode owned by a **deactivated** product shows that product's details and offers to reactivate it, with the price confirmed — it must not create a duplicate, and must not reactivate silently

**Verify:** `npm test` passes.

Four fields. Nothing else. This runs mid-sale with a customer waiting — every extra field is a queue.

**The deactivated case is not an edge case.** `findByBarcode` ignores deactivated products, so a discontinued line scans exactly like an unknown one — and its barcode is still on the packet in the customer's hand. The barcode is `UNIQUE`, so creating a second row is impossible anyway; the question is what the cashier sees. Reactivating silently would sell at whatever price was last set, possibly a year ago, which is the quiet kind of loss this system exists to stop. Show the old name and price, make someone confirm the price, then reactivate.

---

## Task 10 — Tile grid editor

- [ ] `GET /products/tiles` — shows current grid order
- [ ] `POST /products/tiles` — saves a new order
- [ ] Failing test: setting `tile_order` on a product puts it in `listTiles` output
- [ ] Failing test: setting `tile_order` to null removes it

**Verify:** `npm test` passes.

Reordering can be a number typed into a box. Drag-and-drop is not required and is not worth the JavaScript.

---

## Task 11 — Seed the catalogue

Manual work. No code.

- [ ] Create a category list: Bread, Milk & Dairy, Cooldrinks, Cigarettes, Maize & Rice, Tinned, Sweets & Snacks, Fruit & Veg, Spices, Household
- [ ] Enter every unbarcoded item first — all fruit, veg, spices, single cigarettes. **These have no scan fallback, so they must exist before go-live.**
- [ ] Enter roughly 150 of the fastest-moving barcoded lines
- [ ] Set `tile_order` on everything unbarcoded so it appears on the grid
- [ ] Have the accountant check the VAT codes

**Verify:** `listTiles` returns every unbarcoded product. Scanning any of the seeded packaged items finds them.

**VAT reminder:** fresh fruit and veg are zero-rated; spices are standard-rated; cigarettes standard-rated. Three products on one grid, three different codes. Do not guess — if unsure, flag it for the accountant rather than picking one.

---

## Task 12 — Phase 1 done check

Run every command. Do not answer from memory.

- [ ] `npm test` — all pass, zero failures
- [ ] `npm run dev` — clean start
- [ ] Create a WEIGHT product in the browser, confirm the price label says "per kg"
- [ ] Create a pack product and a single product, link them, confirm `costPerChildUnit` is right
- [ ] Scan a real product with a real scanner — confirm `findByBarcode` locates it
- [ ] Quick-add an unknown barcode, confirm it appears in the product list
- [ ] Every unbarcoded item is on the tile grid
- [ ] Float sweep: `parseFloat`, `Number(`, `.toFixed(` appear only in `money.js` and `weight.js`
- [ ] Offline run — **user must do this manually**, agent cannot
- [ ] `git status` clean

---

## Rules for this plan

- One task at a time. No batching.
- Never write implementation before watching its test fail.
- Never claim done without running the verify command in the same session.
- Products are deactivated, never deleted.
- Weight in grams, money in cents, always integers.
- Ask before Task 4 — it recreates a table.
- End every task with the change report.