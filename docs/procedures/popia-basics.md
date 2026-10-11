# POPIA basics for the shop

The Protection of Personal Information Act (POPIA) applies to the shop because the till holds information about real people. This page is what the shop needs to know and do. It is not legal advice; if something here is unclear, ask the accountant or a lawyer.

---

## What the till holds about people

| Whose | What | Why the shop needs it |
|---|---|---|
| Credit customers | Name, phone, address, everything they took on credit and paid, credit limit | To run the credit book and collect what is owed |
| Staff | Name, role, and a **scrambled** (hashed) PIN. The real PIN is never stored. | To know who did each sale, void, discount and cash-up |
| Everyone who did anything | The audit log: who changed a price, voided a sale, set a limit, moved cash | To account for the shop's money |

The till does **not** hold card numbers, ID numbers or bank details. Keep it that way: do not type them into notes or reasons.

Every backup, including the USB copy, holds all of the above.

## The shop's duties, in plain words

1. **Only keep what you need.** Name and phone for a credit customer is enough. Address only if you will use it.
2. **Use it only for the credit book.** Do not use customers' numbers for marketing, or give them to anyone else.
3. **Keep it safe.** This is what the [PC and network checklist](pc-and-network-checklist.md) is for: BitLocker on, own PINs, the till only reachable from the till PC, USB copies locked with a passphrase.
4. **Let people see and correct what you hold about them.** A customer can ask what the shop has on them. Print their **Statement** from the credit book and give it to them. Wrong name, phone or address: correct it on their credit page.
5. **Do not keep it forever.** See below.
6. **Tell people if it leaks.** See below.

## The Information Officer

The **owner** is the shop's Information Officer by law, unless they appoint someone else in writing. The Information Officer must be **registered with the Information Regulator** ([inforegulator.org.za](https://inforegulator.org.za/), eServices portal). This is free.

- [ ] Information Officer registered (date: ______________)

## How long to keep things

- **Sales, VAT and cash-up records**: SARS requires business records to be kept for **at least five years**. They stay in the till.
- **A customer who has stopped buying on credit and owes nothing**: the owner or a manager can **Delete** them from the credit book. They disappear from the book and from the till screens; their past transactions stay with the sales they belong to, for SARS.
- **Staff who leave**: **retire** them on the People screen. Their name stays on the sales they made.

Nothing in the till is ever truly erased. That is on purpose: records of money cannot be allowed to vanish. It is also why the backups must be protected as carefully as the PC.

## If information leaks

For example: the PC is stolen without BitLocker, a USB drive is lost **together with** its passphrase, or someone copies the database.

POPIA section 22 says the shop must tell the **Information Regulator** and **the affected people**, **as soon as reasonably possible** after finding out. Follow **Customer information may have been exposed** in the [incident plan](incident-plan.md).

A lost USB drive on its own, with the passphrase still safe, is not a leak: nobody can read it.

## Staff

- Staff must not show the credit book to other customers, or tell anyone what someone else owes.
- Staff must not take photos of the screen.
- Staff sign in as themselves, so what they do is theirs.
