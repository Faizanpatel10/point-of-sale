# Regex code audit — 2026-11-09

Read-only audit of error swallowing, unused and unwired code, in-memory state,
design risks, and implementation/specification gaps.

No fixes were made. This report is the only file created by the audit.

## Audit baseline

- Repository: Spaza POS
- Branch: `main`
- Audited commit: `7d6ca58`
- Existing work left untouched:
  - modified `docs/test-plan.md`
  - untracked `docs/testing-script.md`
- Fresh verification: `npm test`
  - tests: 640
  - pass: 640
  - fail: 0
- Production scope inspected:
  - `src/**/*.js`
  - `scripts/**/*.{js,mjs,cmd}`
  - `views/**/*.ejs`
  - `locales/*.json`
  - `migrations/*.sql`
  - `package.json`
  - tests and documents where needed to confirm wiring and intent

Passing tests are evidence for the behaviours they cover. They do not prove
that unwritten requirements, hardware, concurrency, recovery, or SARS rules
are complete.

## Regex and cross-reference method

Representative searches:

```text
catch\s*(\([^)]*\))?\s*\{
catch\s*\{
\.catch\s*\(
console\.(error|warn|log)\(
process\.exit\s*\(
JSON\.parse
new Map\(
new Set\(
let\s+(cart|payments|adjustments|tenderedCents|lastSale)\b
setInterval\(
TODO|FIXME|HACK|XXX|known gap|known issue|not implemented|Phase [4-9]
router\.(get|post)\(
response\.render\(
(href|action)=["']/
^export (function|const|class)
t\(\s*["'][^"']+["']
/products/tiles|listTiles|tile_order
addPercentage|changeDue
wouldExceedLimit|completeSale
500000|Tax Invoice|VAT amount
parseFloat
\.(prepare|exec)\(\s*`[^`]*\$\{
db\.transaction\(
```

Matches were traced through imports, route mounts, form actions, redirects,
tests, migrations, translation keys, and specification text. Regex matches
that were intentional or safe are listed under “False positives cleared”.

## Executive result

No empty production catches, missing route mounts, broken form actions,
unreferenced migrations, unused dependencies, floating-point money arithmetic,
or unguarded user-supplied SQL interpolation were found.

The most important findings are:

1. The live sale is one process-wide in-memory cart shared by every browser
   session. A second window or a cashier handover can attribute another
   person’s cart and payments to whoever completes it.
2. The R5,000 customer-detail/full-tax-invoice rule and receipt VAT/tax-invoice
   content are not implemented.
3. Scheduled backup failures are reported to the console only; the visible
   health light detects the consequence later when the backup becomes stale.
4. Several broad catches turn unrelated database failures into misleading
   “name taken”, “customer owes”, or “last owner” messages.
5. The tile-grid subsystem is still stored, routed, rendered, and tested, but
   it is no longer reachable from normal navigation or used by the till.
6. Documents contradict the built app in several places.

---

## High findings

### H1. One process-wide cart is shared by every user and browser window

**Evidence**

- `src/routes/till.js:53-59` creates one closure containing:
  - `cart`
  - `payments`
  - `adjustments`
  - `tenderedCents`
  - `lastSale`
- `src/server.js:62` mounts one `tillRoutes` instance for the whole process.
- `src/routes/till.js:106-109` records the completed sale under the user ID
  from the request that finishes payment.
- `test/idle-lock.test.js:29-65` deliberately proves that a cart survives
  session destruction and sign-in.

**Impact**

- Two browser windows do not have separate carts.
- A manager browsing in another tab can see or change the same live sale.
- After logout or idle lock, the next signed-in person inherits the cart,
  partial payments, and adjustments.
- The final sale is attributed to the person who completes it, not necessarily
  the person who scanned or took the first payment.
- Two simultaneous windows can interleave cart actions.

**Assessment**

This is deliberate for one physical till, but it is a high accountability risk
unless the operational rule “one sale window only; hold or clear before staff
handover” is always followed.

### H2. Required tax-invoice behaviour is absent

**Evidence**

- `docs/POS-System-Specification.md:216-218` requires sales above R5,000 to
  collect customer name, address, and VAT number and print a full tax invoice.
- Regex search found no R500,000-cent threshold or equivalent enforcement in
  `src/`.
- `src/lib/receipt.js:84-129` prints shop details, sale lines, totals,
  adjustments, and payments, but no “Tax Invoice” heading, VAT calculation, or
  customer tax-invoice details.
- The gaps are already acknowledged in `docs/test-plan.md:444-445`.

**Impact**

The current till cannot satisfy the project’s own SARS invoice requirements.
This is a known planned gap, but it must be resolved or explicitly accepted by
the accountant before shop go-live.

### H3. Scheduled backup failures are visible only after a delay

**Evidence**

- `src/lib/backup.js:35-48` catches every scheduled-backup error and calls
  `onError`.
- The default `onError` is `console.error`.
- No audit row or immediate health-state record is written.
- `src/lib/health.js:4,41-47` turns the light red only when the newest backup
  becomes more than two hours old or no backup exists.

**Impact**

A full disk, read-only folder, or failed `VACUUM INTO` can leave the till
trading without current snapshots. The black console may be hidden. The owner
gets a red light eventually, not at the first failed backup.

**Mitigation already present**

The sale path is deliberately not stopped, and the stale-backup health check
does eventually warn the operator.

---

## Error-swallowing and diagnostic findings

### E1. Broad catches mislabel unrelated database failures

Confirmed cases:

- `src/routes/credit.js:183-188`
  - Any `findOrCreateCustomer` failure becomes “customer needs a name”.
- `src/routes/credit.js:340-351`
  - Customer-detail failures other than duplicate name become “needs a name”.
- `src/routes/credit.js:368-371`
  - Any customer-deactivation failure becomes “customer still owes”.
- `src/routes/users.js:56-59`
  - Any `createUser` failure becomes “name already in use”.
- `src/routes/users.js:77-83`
  - Any role/retire failure passed through `lastOwner` becomes “shop needs an
    owner”.

**Impact**

Constraint bugs, read-only database errors, disk failures, and programming
errors can be shown as ordinary validation mistakes. The operator is told to
fix the wrong thing, while the real error is discarded.

**Severity:** Medium.

### E2. Payment and global error logs contain only the message

**Evidence**

- `src/routes/till.js:92-100` restores the cart and logs
  `console.error(error.message)`.
- `src/server.js:116-122` also logs only `error.message`.

**Good behaviour**

The cashier receives a safe generic page, and the live sale is restored during
payment/adjustment/hold failures.

**Gap**

There is no stack, request correlation, sale context, or durable incident
record. A real database I/O failure during trading may be difficult to
diagnose after the console closes.

**Severity:** Medium.

### E3. Backup-directory errors are collapsed into “no backup”

`src/lib/health.js:11-16` catches every `readdirSync` error and returns `null`.
Missing folder, denied access, and an unreadable filesystem all look the same.
The light turns red, but the fix shown to the owner may not identify the true
cause.

**Severity:** Low to medium.

### E4. No production catch body is completely empty

No `catch {}` or `.catch(() => {})` that silently does nothing was found in
production. Most parameterless catches are intentional parsing boundaries:

- money parsing in till, shift, credit, price, and report routes
- weight parsing
- return quantity parsing
- USB decrypt failure converted to a safe passphrase/damage message

Those catches reject bad input rather than swallowing an operational failure.

---

## Fragile failure-boundary findings

### F1. One corrupt held-sale JSON row can block the till

- `src/lib/held.js:1-6` calls `JSON.parse(row.payload)` without row-level
  handling.
- `listHeld()` is called whenever the Till or More page renders.

One damaged row can make every till render fail until the row is repaired
directly in SQLite.

**Severity:** Medium.

### F2. One corrupt audit JSON row can block the audit screen

`src/lib/audit.js:17-31` parses `before` and `after` without row-level handling.
One malformed historical row can make the whole audit page fail.

**Severity:** Medium.

### F3. `/health` is liveness only but looks like readiness

`src/server.js:54` always returns:

```json
{"ok": true}
```

It does not check SQLite, backups, disk, USB recency, or clock state. Those
checks exist under `/checks`. Any deployment or watchdog treating `/health` as
readiness receives a false healthy result.

**Severity:** Medium if externally monitored; low on the current standalone PC.

### F4. Browser-launch failures discard child output

`src/lib/open-browser.js:4-8` starts the browser with `stdio: 'ignore'`.
The server may be healthy while the cashier sees no browser and no launch
error.

**Severity:** Low.

---

## In-memory and lifecycle design findings

### M1. Restart loses live cart and partial-payment progress

- `src/routes/till.js:53-59` stores the live sale only in process memory.
- `test/hardware.test.js:133-177` explicitly proves:
  - completed sales survive
  - held sales survive
  - an unheld live cart is lost

This is deliberate for uncommitted scans. It is less obvious for a split sale:
cash/card/credit part-payments are also in memory until the sale balances.

**Severity:** Medium operational risk; deliberate design.

### M2. `lastSale` and displayed change are ephemeral

`lastSale` is process memory. A restart removes the immediate “Void this sale”
shortcut and the change amount shown after payment. The completed sale remains
in SQLite and its receipt can be opened from Past sales, but transient display
state is gone.

**Severity:** Low to medium.

### M3. Sessions can accumulate for the life of the process

- `src/lib/session.js:3-4` uses module-level Maps.
- Entries are removed only when that token is used after expiry or explicitly
  logged out.
- A replaced cookie that is never presented again leaves its old entry.

The number of staff and logins is small, so this is not an immediate shop risk,
but the structure is not bounded or periodically pruned.

**Severity:** Low.

### M4. Login throttling resets on restart

`src/lib/login-throttle.js:1-6` documents the in-memory design. Restarting the
Node process clears failed PIN attempts and a current lock.

Loopback binding limits the attack surface, so this is an accepted low risk,
not an accidental bug.

### M5. Held sales are recalled by list position, not stable ID

- `src/lib/held.js:18-23` selects a held sale by array index.
- `src/routes/till.js` exposes `/recall/:index`.

With one window this works. With two windows, one recall can shift the list
before the other request and recall/delete a different held sale.

**Severity:** Low under the one-window rule; part of H1 otherwise.

### M6. Credit limit is not enforced inside final sale persistence

- `src/routes/till.js:435-462` checks `wouldExceedLimit` before adding the
  in-memory credit payment.
- `src/lib/sales.js:20-156` enforces payment balance transactionally but does
  not re-check the customer’s credit limit.

There is no asynchronous gap in the current synchronous request, so this is
not a confirmed race in today’s one-process app. It is still a missing
lower-layer invariant: another caller of `completeSale` can bypass the limit,
and future concurrency could invalidate the earlier decision.

**Severity:** Medium design-hardening gap.

---

## Unused and unwired findings

### U1. Tile-grid subsystem is orphaned from normal operation

Still present:

- `migrations/003_products.sql:14` — `tile_order`
- `src/lib/products.js:126-131` — `listTiles`
- `src/routes/products.js:268-290` — GET/POST `/products/tiles`
- `views/products/tiles.ejs`
- tile tests

Not connected:

- `views/products/list.ejs:24-31` has no Tile grid link.
- `src/routes/till.js` never calls `listTiles`.
- The Till deliberately has no tile grid.

The screen can be reached only by typing `/products/tiles`, and changing its
order has no effect on selling.

This also contradicts `docs/POS-System-Specification.md:207-210`, which says
cashiers can tap a tile.

**Severity:** Medium design/documentation gap.

### U2. Twelve stale till translation keys remain

These keys exist in `locales/en.json` but have no production translation call:

- `till.barcode`
- `till.total`
- `till.search`
- `till.change`
- `till.tendered`
- `till.exact`
- `till.otherPay`
- `till.adjustments`
- `till.held`
- `till.tenderFirst`
- `till.entryHelp`
- `till.amountToPayHelp`

`till.changeDue` is still used and is not included.

**Severity:** Low dead configuration.

### U3. Two production exports are test-only leftovers

- `src/lib/money.js:13-18` — `addPercentage`
  - used by tests only
  - appears left from the removed card-surcharge design
- `src/lib/payment.js:32-40` — `changeDue`
  - used by tests only
  - current till calculates cash settlement directly

**Severity:** Low dead code.

### U4. `package.json` points to a file that does not exist

`package.json:5` declares `"main": "index.js"`, but there is no root
`index.js`. npm scripts correctly use `src/server.js`, so shop startup works.
The metadata is still wrong for tools that inspect the package entry point.

**Severity:** Low.

### U5. No broken route/view wiring was found

Confirmed:

- every route module is mounted
- every EJS view is rendered
- form actions match handlers
- redirect targets exist
- all 26 migrations are loaded by the migration runner
- all four dependencies are imported
- every npm script points to an existing file

The tile-grid page is the exception only in navigation/consumer value, not
route existence.

---

## Specification, implementation, and documentation gaps

### G1. Card surcharge text contradicts the built system

- `docs/POS-System-Specification.md:35,214,318,550,588` describes or questions
  a 3% card surcharge.
- `src/lib/payment.js:3-9` explicitly says there is no surcharge because it is
  prohibited.
- Migration 010 removed it.

**Severity:** Medium documentation risk.

### G2. Quick-add VAT documentation is now stale

The code now requires an explicit VAT choice, but:

- `docs/test-plan.md:130,446` says quick-add preselects STD.
- `docs/testing-script.md:352` says the same.

These are pre-existing uncommitted document changes and were not edited by
this audit.

**Severity:** Medium test-instruction error.

### G3. Product stock design contradicts the schema table in the spec

- `docs/POS-System-Specification.md:166` lists `stock_qty` on products.
- Production correctly follows the stronger project rule: stock is the sum of
  `stock_movements`; there is no editable stock column.

The implementation is safer. The specification table is stale.

**Severity:** Medium documentation risk.

### G4. USB frequency contradicts itself

- `docs/POS-System-Specification.md:408` says daily USB copy.
- The as-built text at line 415 and health code allow seven days.

The owner cannot tell whether daily or weekly is the required procedure.

**Severity:** Medium operational-documentation risk.

### G5. `PROJECT.md` phase and login status are stale

`PROJECT.md:11-20,65-69` says:

- Till is in progress
- Credit is not started
- GET `/login` does not exist

All three statements are now false.

**Severity:** Low to medium onboarding risk.

### G6. Weekly and monthly reports are absent

- The specification promises weekly/monthly trends, gross margin, credit
  issued/collected, slow stock, and supplier spend.
- `src/lib/report.js` and `src/routes/report.js` implement only a daily report.

**Severity:** Planned medium feature gap.

### G7. Gujarati and Hindi are not implemented

- Only `locales/en.json` exists.
- No `.woff`, `.woff2`, `.ttf`, or `.otf` font files exist.
- `src/lib/strings.js:3-4` explicitly says English only for now.
- The specification requires English, Gujarati, Hindi, and bundled fonts.

**Severity:** Planned medium accessibility/requirements gap.

### G8. Cloud backup and phone dashboard are absent

The specification documents an encrypted cloud snapshot and read-only owner
dashboard. Current production has local hourly backup and encrypted USB only.
The specification itself marks cloud as not built.

**Severity:** Planned medium resilience/visibility gap.

### G9. Adjustment threshold has no settings UI

The R20 threshold is stored and enforced, but the specification and test plan
acknowledge there is no owner screen to change it.

**Severity:** Low planned gap.

### G10. Printer is not part of health checks

The health light covers backup, USB recency, disk, and clock. It cannot see
browser printer status. This is documented, but the broader architecture tree
still lists printer health.

**Severity:** Low; hardware/browser limitation.

### G11. No app-issued cash-drawer kick

The system relies on the printer driver opening the drawer when printing. The
application does not issue its own drawer command.

**Severity:** Low hardware integration gap; test manually before go-live.

### G12. Pack relationship exists, but there is no break-pack stock action

Pack and child products can be linked and unit cost calculated. There is no
operator workflow that moves one pack out and its child units in, despite the
`BREAK_PACK` stock type remaining in schema/locales.

**Severity:** Medium if the shop sells singles from packs.

---

## False positives cleared

### Parsing catches

Parameterless catches around `parseRands`, `parseWeight`, dates, and return
quantities intentionally turn invalid human input into specific 400 responses.
They do not hide database failures.

### Dynamic SQL

The only production interpolation inside a SQL template is
`src/lib/products.js:63`. Column names are checked against the fixed
`UPDATABLE` Set first, and values remain bound parameters. No user-controlled
SQL injection path was found.

### Money conversion

No `parseFloat` was found in production money code. `Number(rands) * 100` in
`money.js` occurs after a strict decimal-string regex and produces integer
cents.

### Transactions and power safety

- SQLite opens in WAL mode with `synchronous = FULL`.
- `completeSale` writes sale, items, payments, stock, credit, adjustments, and
  audit entries in one transaction.
- void and return paths are transactional.
- tests prove a forced failure during sale persistence leaves no partial sale.
- held sales persist in SQLite.

### Sets and Maps

Most `Set` matches are immutable allow-lists for VAT codes, sell-by values,
migrations, or safe update columns. They are not memory leaks.

### Duplicate-instance handling

`listenLoopback` converting `EADDRINUSE` into “already running” is intentional
for Windows autostart and does not swallow an unexpected server error.

---

## Priority if fixes are authorised later

1. Decide and enforce the ownership model for a live cart across logout, idle
   lock, and multiple windows.
2. Resolve the R5,000/full-tax-invoice and receipt VAT requirements before
   treating the system as SARS-ready.
3. Record the first scheduled-backup failure in visible health state without
   stopping sales.
4. Narrow broad credit/user catches so unexpected database failures reach the
   real error boundary.
5. Harden held/audit JSON parsing so one bad row cannot block a whole screen.
6. Remove or reconnect the tile-grid subsystem.
7. Reconcile specification, project status, and test instructions with the
   built system.
8. Remove verified dead exports and translation keys only after focused tests.

## Final audit conclusion

The core money persistence design is strong: integer cents, parameterised SQL,
transactional sales, WAL, synchronous full, and explicit power-cut tests.

The largest architectural risk is not SQLite. It is process-wide live-sale
state crossing users and windows. The largest go-live gap is tax-invoice/VAT
receipt compliance. The largest operationally swallowed failure is the delay
between an hourly backup failing and the owner seeing a stale-backup warning.

No application code, view, migration, dependency, configuration, or existing
document was changed by this audit.

---

# Expanded regex and security pass

Read-only, like the pass above. Every finding was traced from the regex hit to
the code, and the ones marked **Proven** were run against a throwaway
in-memory database (`:memory:`), never against `data/pos.db`. No PIN guessing
was run against real shop users.

## Patterns searched

| Area | Pattern (ripgrep) | Scope |
|---|---|---|
| Unescaped template output | `<%-` | `views/` |
| DOM / eval sinks | `innerHTML\|outerHTML\|document\.write\|insertAdjacentHTML\|eval\(\|new Function\(` | all js, mjs, ejs |
| Cookies | `response\.cookie\(\|clearCookie\|sameSite\|httpOnly\|secure:` | `src/` |
| Security headers | `helmet\|X-Frame-Options\|Content-Security-Policy\|x-powered-by\|app\.disable\(\|setHeader` | `src/` |
| CSRF / Host / Origin | `csrf\|headers\.origin\|headers\.referer\|headers\.host\|request\.hostname` | `src/` |
| PIN checks and throttle | `verifyManager\(\|verifyPin\(\|isLocked\(\|recordFailure\(` | `src/` |
| Role gates | `role\|ownerOr\|managerOr\|status\(403\)` and every `router.(get\|post\|use)` | `src/routes/` |
| Redirect targets | ``redirect\(\s*`[^`]*\$\{`` | `src/` |
| SQL built from strings | ``prepare\(\s*`[^`]*\$\{`` (multiline) | `src/` |
| Processes | `child_process\|spawn\(\|execSync\|execFile\|\.exec\(` | js, mjs |
| Crypto | `scrypt\|randomBytes\|createCipheriv\|timingSafeEqual\|MIN_PASSPHRASE` | `src/lib/` |
| Filesystem with input | `writeFileSync\|copyFileSync\|mkdirSync\|readdirSync\|rmSync\|path\.(join\|resolve)` | `src/` |
| Logging | `console\.(log\|error\|warn\|info)\(` | `src/`, `scripts/` |
| Loose comparisons / parsing | `[^=!]==[^=]\|[^!]!=[^=]\|parseInt\(…\)\|Number\(request\.` | `src/` |
| ReDoS-shaped regexes | `new RegExp` and nested quantifiers `(…+)+` | `src/` |
| Environment input | `process\.env\.\w+` | `src/`, `scripts/` |
| Tracked sensitive files | `git ls-files` filtered for `.db`, `.env`, `settings.local`, `backups`, `data/`, `scratch` | repo |

---

## S1 — High: manager PIN checks have no attempt limit

**Where:** `src/lib/users.js:24-38` (`verifyManager`), called from
`src/routes/till.js:338` (price override), `:441` (credit over limit),
`:574` (adjustment above threshold), `src/routes/shift.js:113` (cash-drop
witness), `src/routes/sales.js:124` (return) and `:173` (void).

**Evidence:** the regex for `isLocked(` and `recordFailure(` matches only
`src/server.js:89` and `:98`, the sign-in route. None of the six
`verifyManager` call sites check or record failures.

**Why it matters:** a signed-in cashier can submit the manager name with PIN
after PIN on the void or adjustment form. Four digits is 10,000 tries. Each
wrong try costs one scrypt hash, so the whole space is minutes of scripted
work, not days. With the manager PIN, a cashier can void sales and authorise
their own discounts. That is exactly the control these PIN prompts exist for.

**Direction if authorised:** reuse the existing `login-throttle` with a
separate key per manager name, checked inside `verifyManager`, so every
caller gets it at once.

## S2 — Medium: own-PIN change has no attempt limit

**Where:** `src/routes/users.js:125-137`.

**Evidence:** `verifyPin(String(request.body.current_pin ?? ''), …)` with no
`isLocked` or `recordFailure` around it.

**Why it matters:** someone who finds a till left signed in can walk the
current PIN, then set a new one and lock the real person out. The comment
above the route says knowing the current PIN "is the proof it is you"; with no
limit, that proof is weak.

## S3 — Medium (Proven): a missing PIN crashes sign-in and reveals real names

**Where:** `src/server.js:93-95` passes `request.body.pin` to `verifyPin`
without `String(...)`. `src/lib/pin.js:26` then calls `scryptSync` on it.

**Proof (in-memory database, a test user `Probe`):**

```
POST /login  name=Nobody             -> 302 /login?failed=1
POST /login  name=Probe              -> 500
POST /login  name=Probe&pin=1&pin=2  -> 500
```

`scryptSync` throws `ERR_INVALID_ARG_TYPE` for `undefined` and for an array.
Express gives an array when the field is repeated.

**Why it matters:**

- The answer differs by whether the name exists: a 500 error for a real
  person and the normal failure page otherwise. The comment at
  `server.js:96-97` says the screen must not reveal this.
- The throw happens before `recordFailure(key)`, so these attempts never
  count towards the lock.
- Every other PIN check in the codebase already wraps the input in
  `String(… ?? '')`. Sign-in is the one that doesn't.

## S4 — Low: sign-in timing also reveals real names

**Where:** `src/server.js:93-95`.

For an unknown name, `findUserByName` returns null and no hash is computed.
For a real name, one scrypt hash runs. The difference is measurable. The
same shape exists in `verifyManager`.

This matters less than S3 because the server listens on loopback only, and
names are not secret in a small shop (`users.js:4-7` says so).

## S5 — Low: one shared sign-in lock for the whole till

**Where:** `src/server.js:87`, which uses `request.socket.remoteAddress` as the key.

Because the server binds to `127.0.0.1`, every request has the same address.
Five wrong PINs by anyone lock everyone out for a minute. That is a speed bump
for guessing, but also a way for one person to block a colleague's sign-in at
the till. A key that included the typed name would separate the two.

## S6 — Medium (Proven by reading): a cashier can change a price through quick-add

**Where:** `src/routes/products.js:248-255`.

**Evidence:** when the scanned barcode belongs to a deactivated product,
quick-add runs `updateProduct(db, existing.id, fields)`. `fields` comes from
`fieldsFromForm`, which includes `price_cents: parseRands(body.price)`.
`UPDATABLE` (`src/lib/products.js:51`) allows `price_cents`.

There is no role check on this path, and `changeProductPrice` is not called.

**Why it matters:** the edit form (`products.js:315`) refuses a cashier price
change, and the prices screen records history. This path does neither, so a
cashier can bring a product back at any price, and no `price_history` row is
written.

## S7 — Medium: product actions open to every role

**Evidence:** in `src/routes/products.js`, `ownerOr` is called only by
`/import` (`:167`, `:172`). The only role test elsewhere is the cashier price
lock at `:315`. These routes need only a session:

| Route | What any signed-in user can do |
|---|---|
| `POST /products` (`:184`) | create a product at any price, VAT code and cost |
| `POST /products/:id` (`:304`) | change VAT code, cost, name, barcodes, pack links (price is locked for cashiers) |
| `POST /products/:id/deactivate` (`:350`) | hide a product from the till |
| `POST /products/:id/reactivate` (`:356`) | bring one back |
| `POST /products/tiles` (`:278`) | write any string into `tile_order` for any id |

None of the deactivate, reactivate, VAT-code or cost changes write an audit
row. A VAT-code change alters what SARS sees on every later sale.

The spec does not say who may add or edit products. This is a decision for
the owner, not a fix to guess at.

## S8 — Medium: hourly backups are unencrypted copies of everything

**Where:** `src/lib/backup.js:27-31` writes `VACUUM INTO backups/pos-….db`.

That file holds customer names, phone numbers and debts (POPIA personal
information), every sale, and every user's `pin_hash` and `pin_salt`.

PINs are 4+ digits (`pin.js:15`). With the hash and salt in hand, the whole
space is 10,000 scrypt hashes per user, which takes minutes on any laptop. So
anyone who copies `backups/` off the PC can recover every PIN, and with it
the manager's authority.

The USB copy is encrypted with AES-256-GCM (`usb-backup.js:21-26`). The local
folder is not. The protection today is only Windows access to the PC.

`git check-ignore` confirms `backups/`, `data/`, `*.db`, `*-wal`, `*-shm`,
`.env` and `scratch/` are all ignored. Nothing sensitive is in git. The
`??` lines in the session's opening git status were a stale snapshot. Current
`git status --ignored` lists them as ignored (`!!`).

## S9 — Low: weak PINs already in the database are never re-checked

`pinProblem('1234')` returns `'obvious'`, so neither the People screen nor
`scripts/add-user.mjs` would accept it today. The Faizan owner account signs
in with `1234`, so it was set before the rule or written directly. Sign-in
does not check an existing PIN against `pinProblem`, so old weak PINs stay
valid indefinitely.

This is the owner account: changing it from `/account/pin` before go-live
closes it.

## S10 — Low: no security headers; Express advertises itself

**Proven** with an in-memory app on `GET /login`. The response headers are only
`content-type`, `content-length`, `etag`, `date`, `connection`, `keep-alive`
and `x-powered-by: Express`.

There is no `X-Frame-Options` or `frame-ancestors`, no
`Content-Security-Policy`, and no `X-Content-Type-Options`. The regex for
`helmet|setHeader|app.disable` found nothing in `src/`.

Risk is low because of loopback-only binding and `sameSite: 'strict'`. Even
so, `app.disable('x-powered-by')` and a `frame-ancestors 'none'` header cost
one line each and need no dependency.

## S11 — Low: Host header not checked (DNS rebinding)

**Proven**: `GET /health` with `Host: evil.example` returns 200.

A web page opened in the till browser could rebind its own domain to
`127.0.0.1` and talk to the till. The browser would not send the `sid` cookie
to that domain, so it cannot act as a signed-in user. It can still:

- read `/login` and `/health`;
- post sign-in attempts, which trip the shared one-minute lock in S5.

Checking that `Host` is `127.0.0.1:<port>` or `localhost:<port>` closes this.

## S12 — Low: CSRF relies on `sameSite: 'strict'` alone

**Where:** `src/server.js:103`.

There are no CSRF tokens and no Origin check (the regex for
`csrf|headers.origin|headers.referer` found nothing). Strict same-site stops
other websites. Any other web service on the same PC, such as a router admin
page or a dev server on another `127.0.0.1` port, counts as the **same site**,
so strict does not stop it.

An `Origin` check on POST requests would cover this without tokens.

## S13 — Low: sessions survive a PIN reset

**Where:** `src/lib/users.js:89-103`, `src/lib/session.js`.

`setUserPin` changes the hash but leaves that user's existing sessions in the
`sessions` Map. If an owner resets a PIN because it leaked, anyone already
signed in under it stays signed in until the 60-minute idle lock.

Role changes and retiring are not affected. `userFromRequest` reads
`role` and `active = 1` fresh on every request (`session.js:52`), and every
router's gate uses `userFromRequest`. The till's own `userIdFrom`
(`till.js:64-67`) skips the active check, but it runs only behind that gate.

## S14 — Info: tracked agent settings file

`git ls-files` shows `.claude/settings.local.json` is committed. It contains
no secrets. It sets `"defaultMode": "bypassPermissions"` and allows `"Bash"`
generally, which is a decision about AI tooling, not the till. It is listed
here only because "local" settings files are usually not committed.

## S15 — Info: owner-chosen USB backup folder

**Where:** `src/routes/backup.js:37-45`.

The folder is any path that `existsSync` accepts, including a network share
(`\\host\share`). It is owner-only, and the file is encrypted, so this is a
choice the owner makes, not a hole. The error message echoes the path back,
and EJS escapes it.

---

## Security patterns checked and clean

| Check | Result |
|---|---|
| `<%-` raw output in views | none; every value goes through escaped `<%=` |
| `innerHTML`, `eval`, `new Function`, `document.write` | none |
| SQL built with `${}` | one: `UPDATE products SET ${assignments}` (`products.js:63`), column names limited by the `UPDATABLE` allow-list; values are bound |
| `LIKE` searches | bound parameters; a typed `%` only widens the search |
| Redirects | every target is a fixed path plus a database id or `encodeURIComponent`; `returnPath` accepts only `'till'`; no open redirect |
| `child_process` | only `open-browser.js`, with the port from `.env`, not from any request |
| Session tokens | `randomBytes(32)` hex, `httpOnly`, `sameSite: 'strict'`, forgotten server-side on logout and idle |
| PIN hashing | scrypt, 16-byte random salt per user, `timingSafeEqual` |
| USB backup crypto | AES-256-GCM, random salt and IV per file, auth tag checked, 12-character passphrase minimum |
| Logging | `console.error(error.message)` only; no request bodies, PINs, customer records or payments logged |
| Audit of PIN changes | `USER_PIN` records the name only, never the PIN or hash |
| Loose `==` / `!=` | all are `== null` / `!= null`, the deliberate null-or-undefined idiom |
| `parseInt` without radix | none; ids use `Number(...)` and SQLite lookups |
| ReDoS | no `new RegExp`, no nested quantifiers; the cookie regex `(?:^\|;\s*)sid=([0-9a-f]+)` is linear |
| Route gates | every router except `/login`, `/logout`, `/health` and static files requires a session through `userFromRequest` |
| Secrets in git | none; `.env`, databases, WAL files, backups and scratch are ignored |

---

## Security priority if fixes are authorised later

1. **S1** Throttle `verifyManager`. It guards voids, returns, adjustments and
   credit overrides.
2. **S3** Make sign-in treat a missing or repeated PIN as a wrong PIN. One
   `String(… ?? '')`, matching every other call site.
3. **S6** Close the quick-add price path for cashiers, and record its price
   history.
4. **S9** Change the `1234` owner PIN before go-live. This needs no code.
5. **S7** Owner decides who may create, deactivate and re-code products.
   Then gate and audit those routes.
6. **S8** Decide whether local hourly backups should be encrypted like the
   USB copy, or protected by Windows folder permissions.
7. **S2, S5** Throttle the own-PIN change, and key sign-in attempts by name
   as well as address.
8. **S10–S13** Headers, Host check, Origin check, and dropping sessions on PIN
   reset. Each is small, and none is urgent while the till stays on loopback.

No application code, view, migration, dependency, configuration, or test was
changed by this pass. Only this document was appended to.
