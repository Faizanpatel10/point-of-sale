# CLAUDE.md — Spaza POS

Read this before writing any code in this repository.

---

## What this is

A point-of-sale system for a single shop. It runs on one PC in the shop and handles real money and real customer debt every day. The shop does not charge or show VAT.

**Built by one developer who is learning. Not for resale.**

Full specification: `docs/POS-System-Specification.md`

---

## The five hard rules

### 1. Money is integers. Always.

Every monetary value in this codebase is an **integer number of cents**. No floats. No `Number`. No `parseFloat`.

```js
// WRONG — will silently lose money
const total = 49.90 + 12.35;   // 62.249999999999996

// RIGHT
const totalCents = 4990 + 1235; // 6225
```

Convert to rands only at the moment of display or printing. Database columns are `INTEGER`. Every function that touches money takes and returns cents. Name variables `_cents` so a mistake is visible on sight.

This is not a style preference. A rounding error that appears once per thousand sales is undetectable in testing and catastrophic in a shop.

### 2. No production code without a failing test first

Write the test. Run it. **Watch it fail.** Then write the minimum code to pass it.

If you didn't watch it fail, you don't know it tests the right thing.

Wrote the code first? Delete it and start over. Don't "adapt" it, don't keep it as reference. Delete means delete.

This applies with no exceptions to: money arithmetic, credit balances, stock movements, payment splits. If you think "this bit is too simple to test," that is exactly the bit that will break.

### 3. No completion claims without fresh evidence

Never say "done", "fixed", "should work", "that's passing", or "looks correct" without having run the verification command **in this same message** and read its full output.

| Claim | What proves it |
|---|---|
| Tests pass | Test output showing 0 failures |
| Bug fixed | A test reproducing the original symptom, now passing |
| Build works | Build command, exit code 0 |

Confidence is not evidence. "Should work" means run it.

### 4. No fixes without root cause

When something breaks: read the full error, reproduce it reliably, check what changed recently, and find out *why* before touching anything.

Patching a symptom in a system that handles money creates a second, quieter bug. Under time pressure this rule matters more, not less.

### 5. Simplest thing that works

- No feature that wasn't asked for
- No abstraction for single-use code
- No configurability nobody requested
- No error handling for impossible states
- Wrote 200 lines that could be 50? Rewrite it.

**The test:** would a senior engineer call this overcomplicated? Then it is.

---

## Scope discipline

The spec defines what gets built. Anything not in the spec does not get built.

When asked for a login screen, build a login screen. Not a role-based permission framework, not an audit middleware, not a plugin architecture. Those may come later, from the spec, in their own phase.

**When editing existing code:**
- Touch only what the task requires
- Don't "improve" adjacent code, comments, or formatting
- Don't refactor working code
- Match the existing style even if you'd write it differently
- Notice dead code? Mention it. Don't delete it.

Every changed line must trace directly to the task at hand.

---

## Before implementing anything

State assumptions out loud. If there are two reasonable interpretations, present both — don't silently pick one. If a simpler approach exists, say so. If something is unclear, stop and ask.

For any multi-step task, state the plan first:

```
1. [step] → verify: [command]
2. [step] → verify: [command]
3. [step] → verify: [command]
```

---

## Project-specific rules

### Database
- SQLite in **WAL mode**, `synchronous = FULL`. The shop loses power; the database must not care.
- Stock level is never a column you edit. It is the sum of `stock_movements`.
- Every money-affecting write is a transaction. Partial sales must be impossible.
- Migrations are forward-only and numbered. Never edit a migration that has run in the shop.

### The till screen
- **Zero network calls in the critical path.** Scanning, adding to cart, taking payment, printing — all local, all synchronous.
- Must work fully with the internet disconnected. Test it that way.
- Every action reachable in one tap. If a cashier needs a second screen to complete a sale, the design is wrong.

### Money handling
- A sale is only complete when payments + adjustments == total. Enforce this in the database layer, not the UI.
- Split payments are normal, not an edge case.
- Every adjustment (rounding / discount / giveaway) records a type, a reason and a user. No exceptions, no defaults.

### Tax
- The shop does not charge or show VAT. No screen, receipt, or product form asks for it.
- The database columns that once held a VAT code are still there. New products store `ZER` so those rows stay valid. Do not add a VAT field back.

### Security
This system holds cash records, customer debt, and personal information — POPIA applies.
- Parameterised queries only. No string-concatenated SQL, ever.
- No secrets in the repo. Config comes from `.env`, which is gitignored.
- PINs are hashed, never stored or logged in plain text.
- Never log full customer records or payment details.
- The cloud sync is **outbound only**. Nothing external ever writes to the shop database.

### Language
- All user-facing strings live in translation files. Never hardcoded.
- English, Gujarati, Hindi. Fonts bundled locally, never fetched from a CDN.
- Receipts are always English — they are tax documents.

### Scratch files
- Throwaway verification scripts go in `scratch/`, which is gitignored. Never write them outside the repo.

### Committing
- Never chain `git commit` onto a test run with `&&` or `;`. Run the suite as its own command, read the output, then commit in a separate command.
- `npm test | grep ... && git commit` commits on **grep's** exit status, not the test result. A grep that finds the word "fail" succeeds, so the commit proceeds while the suite is red.
- `npm test ; git commit` commits regardless of the result, which is worse.
- This has produced bad commits more than once in this project. The verification is worthless if the thing being verified cannot stop the commit.

### Writing test code
- Use the Edit and Write tools for any code containing a regex or an escape sequence. Never a shell heredoc.
- Heredocs have silently corrupted regexes twice: `\s` arrived as `s`, and `\b` arrived as a literal backspace byte. Both produced patterns that could never match, so a test failed for a reason that had nothing to do with the code, or passed while asserting nothing.
- If a pattern is awkward to escape, use a plain string search instead. `css.indexOf('.layout {')` is harder to get wrong than a regex built from a selector.

---

## Definition of done

A task is done when all of these are true:

- [ ] A test existed first and was watched failing
- [ ] The test passes now, and the full suite passes
- [ ] Verification command run and output read in this session
- [ ] No code added beyond what the task required
- [ ] Money handled as integer cents throughout
- [ ] Works with the network disconnected (if it's till-path code)
- [ ] Committed with a message explaining *why*, not *what*

---

## Never

- Never commit directly to `main` without asking
- Never use floats for money
- Never write SQL by string concatenation
- Never claim something works without running it
- Never add a dependency without saying why a stdlib approach won't do
- Never build past the current phase of the spec

---

## Working rhythm

One phase at a time. One task at a time. Commit often.

**Go-live is at the end of Phase 3.** Everything after that is built while the shop is already using the system. A feature that isn't in the shop isn't finished — it's just code.

## Autonomy

Decide and proceed without asking. Pick the best option
yourself and state the choice in one line as you go.

Do NOT stop to ask about:
- library or dependency choices
- file and folder naming
- code structure within a task
- test structure
- commit messages
- anything already settled by the spec or plan

ALWAYS stop and ask before:
- deleting any file or folder
- git rm, rm, or removing tracked files
- git reset --hard, git checkout -- , force push
- dropping a database table or column
- overwriting a file whose contents you have not read
- editing or deleting a migration that has already run
- changing anything in docs/

Destructive actions are never implied by a task. If a task
seems to require deleting something, stop and ask first —
even if deleting looks obviously correct.

Exception: the TDD rule stands. Code written before its
failing test gets deleted, and that needs no permission.

## Change report

End every task with a plain list of everything touched,
under the heading "Changed in this task":

- files created
- files edited, and what changed in each
- files deleted
- dependencies added or removed
- config or settings altered
- commits made, with hashes

Include anything done beyond the literal task instruction,
and say why it was needed. Small edits count — a tidy-up,
a rename, a fixed typo, a gitignore line.

If nothing extra was done, say so explicitly.

This list is not a summary of the work. It is a record of
what changed on disk, so nothing happens unnoticed.