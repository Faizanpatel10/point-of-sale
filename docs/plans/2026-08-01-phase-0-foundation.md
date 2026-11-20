# Phase 0: Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Read `CLAUDE.md` before starting.

**Goal:** A running Express server, a SQLite database that survives power loss, and a fully tested money module — with nothing else built.

**Architecture:** Node + Express serving EJS templates over a local SQLite file in WAL mode. Single process, single machine, no network dependency. Migrations are numbered SQL files applied in order by a small runner.

**Tech Stack:** Node.js LTS, Express, better-sqlite3, EJS, `node:test` (built in), `node:crypto` (built in).

**Out of scope for Phase 0:** products, sales, the till, login screens, any UI beyond a health check. If you find yourself building those, stop.

---

## Task 0 — Prerequisites

- [x] Run `node --version`. Must be v20 or higher. If missing, install Node LTS from nodejs.org, then reopen the terminal.
- [x] Run `git --version`. If missing, install Git for Windows from git-scm.com, then reopen the terminal.
- [x] Run `claude --version`. Confirm it responds.

**Verify:** All three commands print a version number.

**Note:** `better-sqlite3` is a native module. On Windows it normally installs from a prebuilt binary. If `npm install` tries to compile and fails, install the Visual Studio Build Tools (C++ workload) and retry — do not switch to a different SQLite library to avoid the problem.

---

## Task 1 — Initialise the project

- [x] Run `git init`
- [x] Create `.gitignore` containing: `node_modules/`, `.env`, `*.db`, `*.db-wal`, `*.db-shm`, `data/`
- [x] Run `npm init -y`
- [x] In `package.json`, set `"type": "module"` and add scripts: `"test": "node --test"`, `"dev": "node src/server.js"`
- [x] Run `npm install express better-sqlite3 ejs dotenv`
- [x] Run `git add -A && git commit -m "Initialise project"`

**Verify:** `npm test` runs and reports 0 tests without error. `git log` shows one commit.

---

## Task 2 — Money module (TDD)

This is the most important module in the codebase. Every rand the shop handles passes through it. Build it first, test it hardest.

All values are **integer cents**. No floats anywhere in this file.

- [x] Create `test/money.test.js`
- [x] Write a failing test: `parseRands("49.90")` returns `4990`
- [x] Run `npm test`. **Watch it fail.** Confirm it fails because the function doesn't exist, not because of a typo.
- [x] Create `src/lib/money.js` and write the minimal `parseRands` to pass
- [x] Run `npm test`. Confirm it passes.
- [x] Run `git commit -m "Add parseRands"`

Now repeat that exact five-step cycle — failing test, watch it fail, minimal code, watch it pass, commit — for each of these:

- [x] `formatRands(4990)` returns `"R49.90"`
- [x] `formatRands(0)` returns `"R0.00"`
- [x] `formatRands(5)` returns `"R0.05"` (not `"R0.5"`)
- [x] `parseRands("49.9")` returns `4990` (single decimal place)
- [x] `parseRands("49")` returns `4900` (no decimal point)
- [x] `parseRands("R49.90")` returns `4990` (tolerates the currency symbol)
- [x] `parseRands("abc")` throws
- [x] `parseRands("49.999")` throws (more precision than a cent)
- [x] `addPercentage(10000, 3)` returns `10300` (the 3% card surcharge)
- [x] `addPercentage(4990, 3)` returns `5140` — verify the rounding rule by hand first: 4990 × 1.03 = 5139.7, rounds half-up to 5140
- [x] `addPercentage(1, 3)` returns `1` (rounding a single cent must not lose or invent money)
- [x] `sumCents([1990, 2500, 5])` returns `4495`
- [x] `sumCents([])` returns `0`

**Verify:** `npm test` shows all money tests passing, zero failures.

**Critical:** Every function takes cents and returns cents. `parseRands` and `formatRands` are the *only* two places a decimal string may appear. If a third function starts handling rands, the design has drifted.

---

## Task 3 — Database connection

- [x] Create `test/db.test.js`
- [x] Write a failing test: opening the database and querying `PRAGMA journal_mode` returns `"wal"`
- [x] Run `npm test`. Watch it fail.
- [x] Create `src/lib/db.js` that opens a SQLite file and sets `journal_mode = WAL` and `synchronous = FULL`
- [x] Run `npm test`. Confirm it passes.
- [x] Write a second failing test: `PRAGMA foreign_keys` returns `1`
- [x] Watch it fail, enable foreign keys, watch it pass
- [x] Commit

**Verify:** `npm test` passes. The test database file appears and is gitignored.

**Why this matters:** WAL mode plus `synchronous = FULL` is what stops a power cut mid-sale from corrupting the database. This is the single most important line of configuration in the project.

---

## Task 4 — Migration runner

- [x] Write a failing test: running migrations against an empty database creates a `schema_migrations` table
- [x] Watch it fail
- [x] Create `src/lib/migrate.js` — reads `.sql` files from `migrations/` in filename order, applies any not yet recorded, records each one
- [x] Watch it pass, commit
- [x] Write a failing test: running migrations twice applies each file only once
- [x] Watch it fail, fix, watch it pass, commit

**Verify:** `npm test` passes. Running the migration function twice in a row produces no error and no duplicate work.

Keep this file small. It reads a directory, compares against a table, runs SQL in a transaction. Roughly 40 lines. If it grows past 80, it is doing too much.

---

## Task 5 — First migration

- [x] Create `migrations/001_initial.sql` with two tables only:
  - `settings` — `key TEXT PRIMARY KEY`, `value TEXT NOT NULL`
  - `users` — `id INTEGER PRIMARY KEY`, `name TEXT NOT NULL`, `pin_hash TEXT NOT NULL`, `pin_salt TEXT NOT NULL`, `role TEXT NOT NULL`, `language TEXT NOT NULL DEFAULT 'en'`, `active INTEGER NOT NULL DEFAULT 1`
- [x] Write a failing test: after migrating, both tables exist and `users` has the expected columns
- [x] Watch it fail, run the migration, watch it pass, commit

**Verify:** `npm test` passes.

**Do not** add products, sales, or customers yet. Those tables belong to the phases that use them, and writing them now means writing them blind.

---

## Task 6 — PIN hashing

Use `node:crypto` `scrypt`. No bcrypt, no argon2 — the standard library covers this and every dependency is a thing that can break.

- [x] Write a failing test: `verifyPin` returns true for a correct PIN against its own hash
- [x] Watch it fail, implement `hashPin` and `verifyPin` in `src/lib/pin.js`, watch it pass, commit
- [x] Write a failing test: `verifyPin` returns false for a wrong PIN
- [x] Watch it fail, watch it pass, commit
- [x] Write a failing test: hashing the same PIN twice produces two different hashes (salts must differ)
- [x] Watch it fail, watch it pass, commit

**Verify:** `npm test` passes. Search the codebase for the string `pin` and confirm no plaintext PIN is ever logged or stored.

---

## Task 7 — Server boots

- [x] Write a failing test: `GET /health` returns status 200 and a JSON body containing `{ ok: true }`
- [x] Watch it fail
- [x] Create `src/server.js` — Express app, EJS view engine, one `/health` route, runs migrations on startup, listens on a port from `.env`
- [x] Create `.env.example` with `PORT=3000` and `DB_PATH=./data/pos.db`. Commit the example, never the real `.env`.
- [x] Watch it pass, commit

**Verify:**
- `npm test` — all tests pass, zero failures
- `npm run dev` — server starts, prints the port
- Open `http://localhost:3000/health` in a browser — shows `{"ok":true}`

---

## Task 8 — Phase 0 done check

Confirm every line below by running the command, not by memory:

- [x] `npm test` — all pass, zero failures
- [x] `npm run dev` — server starts clean, no warnings
- [x] `git status` — working tree clean
- [x] `git log --oneline` — a commit per task, messages explain *why*
- [x] Search the whole codebase for `parseFloat`, `Number(`, and `.toFixed(` — the only permitted hits are inside `src/lib/money.js`
- [x] Disconnect the internet, run `npm test` and `npm run dev` again — both must work

**Only when all six pass is Phase 0 complete.**

---

## Rules for this plan

- One task at a time. Do not read ahead and batch.
- Never write implementation code before its failing test has been run and watched.
- Never claim a task is done without running its verify command in the same session.
- If something is unclear, stop and ask. Do not guess.
- If a task seems to need more code than described, say so before writing it.