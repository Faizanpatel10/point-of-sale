# Working-app test

Tick **Yes** if it does exactly what the line says. Tick **No** if it does anything else — write what you saw on that line.

Use the **shop till** the way you will on a real day (`http://127.0.0.1:3000`). Do not use a real customer’s credit page for the credit tests — use a name like `TEST DoNotKeep`.

Date: __________   Who: __________

---

## 0. Before you start

The till PC is already installed. A new PC is set up with `python3 scripts/deploy_setup.py` (it asks for the port and backup passphrase, then you finish `/setup` in the browser) or by hand, as in the [PC checklist](procedures/pc-and-network-checklist.md). That script can also push the code and these docs to a private GitHub repo. It never pushes `.env` or the shop database.

- [ ] Yes / [ ] No — Close any old till window (Ctrl+C, then wait for the prompt).
- [ ] Yes / [ ] No — Open the till the normal way you will use in the shop (Spaza POS after Windows sign-in, or `scripts\start-till.cmd`).
- [ ] Yes / [ ] No — A black console window stays open. Do not close it.
- [ ] Yes / [ ] No — The browser opens to `http://127.0.0.1:3000`.
- [ ] Yes / [ ] No — You land on **Sign in**, not the till.

---

## 1. Sign in and lockout

- [ ] Yes / [ ] No — Open the site with no session → **Sign in**.
- [ ] Yes / [ ] No — Wrong name → refused. Stay on sign-in. Message does not say whether the name or the PIN was wrong.
- [ ] Yes / [ ] No — Right name, wrong PIN → refused. No till. Same message as wrong name.
- [ ] Yes / [ ] No — Name with extra space or different capitals → still signs in if the PIN is right.
- [ ] Yes / [ ] No — Five wrong PINs in a row → locked about a minute. Wait, then the right PIN works.
- [ ] Yes / [ ] No — Sign in as **cashier** → till opens. You should **not** see **Change prices**, **People**, or **USB backup**.
- [ ] Yes / [ ] No — Cashier should **not** see **Day’s figures** or **Audit log**.
- [ ] Yes / [ ] No — **More → Sign out**. Opening `/till` again sends you back to sign-in.
- [ ] Yes / [ ] No — Sign in as **manager** → till opens. You **do** see **Day’s figures** and **Audit log**. You do **not** see **Change prices** (that is owner only).
- [ ] Yes / [ ] No — Sign in as **owner** → till opens. You see **Change prices**, **People**, **USB backup**, **Day’s figures**, **Audit log**.

---

## 2. Open the drawer for the day

- [ ] Yes / [ ] No — **More → Open till**.
- [ ] Yes / [ ] No — Type the float in rands (what is actually in the drawer).
- [ ] Yes / [ ] No — Unreadable float (letters) → refused. Nothing opens.
- [ ] Yes / [ ] No — A good float → shift is open. More now offers **Cash up** and **Cash to the safe**, not open again.
- [ ] Yes / [ ] No — Try to open a second shift while one is open → sent to **Cash up**, not a second shift.

---

## 3. Empty till and clock

- [ ] Yes / [ ] No — Empty cart says nothing is in the sale yet.
- [ ] Yes / [ ] No — Shop clock on the till matches the wall (South Africa time).
- [ ] Yes / [ ] No — Cursor sits in the item box so a scan can land immediately.
- [ ] Yes / [ ] No — Light on the top bar is there (**All fine** green, or **Check the till** red). Tapping it opens the checks page. Selling still works if it is red.

---

## 4. Ring up goods (each)

- [ ] Yes / [ ] No — Scan a known barcode → one line, right name, right price, **1 item**.
- [ ] Yes / [ ] No — Scan the same barcode again → quantity becomes 2, not a second line (for “each” items). Total doubles.
- [ ] Yes / [ ] No — Type part of a product name → pick from the list → it lands in the cart.
- [ ] Yes / [ ] No — Type a short rand amount with no matching barcode (e.g. `45`) → an **Item** line at that price (open price).
- [ ] Yes / [ ] No — Type a long unknown barcode (6+ digits, not in the shop) → Quick add / missed scan, **not** a giant price.
- [ ] Yes / [ ] No — Quick add: fill name and price. Save → back on the sale with it added.
- [ ] Yes / [ ] No — Change quantity to 3 → line and total update.
- [ ] Yes / [ ] No — Quantity `2.9` on an each item → refused. Line unchanged (never quietly 2).
- [ ] Yes / [ ] No — Set quantity to 0 → line disappears.
- [ ] Yes / [ ] No — **Remove** on a line → that line goes, others stay. Audit log later shows **Taken off the sale**.
- [ ] Yes / [ ] No — Lines are numbered 1, 2, 3… Item count at the top is right.
- [ ] Yes / [ ] No — This shop has **one** till PC. A second browser on the same PC shares the **same** cart (one sale in memory). Do not sell from two windows.

---

## 5. Weighed goods

- [ ] Yes / [ ] No — Add a by-weight product → it asks for weight.
- [ ] Yes / [ ] No — Type the scale reading (e.g. `1.35`) → priced per kg, shown in kg, stored in grams. Example: 1.350 kg × R35.00 = **R47.25**.
- [ ] Yes / [ ] No — Nonsense weight (`abc`) → refused, nothing added.
- [ ] Yes / [ ] No — Re-weigh the same line without removing it (change the grams / weight on the line) → total updates.

---

## 6. Price cut on a line (manager)

- [ ] Yes / [ ] No — As cashier, change a line price by a **small** amount (under R20 off) → it takes. No manager asked.
- [ ] Yes / [ ] No — Price **up** → it takes. No manager.
- [ ] Yes / [ ] No — Cut a line by a **large** amount (R20 or more off) → asks for manager name and PIN.
- [ ] Yes / [ ] No — Wrong manager PIN → price does not change.
- [ ] Yes / [ ] No — Cashier’s own PIN in the manager boxes → refused.
- [ ] Yes / [ ] No — Right manager → price changes for **this sale only**. The product’s shelf price on Products is unchanged.
- [ ] Yes / [ ] No — Audit log does **not** treat that markdown as a catalogue price change. (Shelf changes are section 15.)

---

## 7. Cash sale (happy path)

- [ ] Yes / [ ] No — Ring up one cheap item.
- [ ] Yes / [ ] No — Leave **They gave** blank → **Cash** → refused. It asks how much they handed you. **Nothing recorded.**
- [ ] Yes / [ ] No — Type the exact amount → **Cash** → change **R0.00**. Sale completes. Sale number shows. Change is the biggest thing on screen.
- [ ] Yes / [ ] No — Next sale: **Exact** → the amount box fills with what is due (rounded to 5c) → **Cash** → change **R0.00**.
- [ ] Yes / [ ] No — Type cash larger than the total (e.g. `20` on R17.50) → change is the difference (**R2.50**). No note buttons.
- [ ] Yes / [ ] No — Type letters in the amount → refused. Sale still on screen.
- [ ] Yes / [ ] No — Type cash **short** of the total → part payment. **Still to pay** updates. Sale not complete yet.
- [ ] Yes / [ ] No — **Clear** on the amount box empties a mistype.
- [ ] Yes / [ ] No — Finish with the rest (Cash or Card). Sale number goes up by one. No gaps, no repeats.
- [ ] Yes / [ ] No — **Next customer** → empty till, change gone.
- [ ] Yes / [ ] No — Tap **Cash** twice quickly on one sale → **one** sale, not two (**Past sales**).
- [ ] Yes / [ ] No — Cash total of a messy cent amount (e.g. open-price `17.48`) rounds to nearest 5c and shows a **rounding** line. Card must not round (section 8).
- [ ] Yes / [ ] No — **Print receipt** → English, shop name, address, sale number, cashier, lines, total, payments, change. No tax wording. **VOID** not shown.
- [ ] Yes / [ ] No — A small receipt and one over R5,000 (Coke, qty `160`): neither says tax or VAT. The large sale pays with Cash, Card and Credit, the same as a small one.
- [ ] Yes / [ ] No — Two people: Carol scans bread, Sipho signs in and scans Coke → Sipho sees only Coke. Carol signs back in → only her bread.
- [ ] Yes / [ ] No — Carol **Hold**s a sale → Sipho can recall it from **More**.

---

## 8. Card

- [ ] Yes / [ ] No — Ring up a sale → **Card**.
- [ ] Yes / [ ] No — Till asks **Did the card go through?** Yes and No boxes the same size.
- [ ] Yes / [ ] No — **No** → sale stays on the till, not recorded. You can still pay another way.
- [ ] Yes / [ ] No — **Yes** → sale recorded. Amount exact to the cent. **No** 5c rounding line. **No** 3% surcharge. Total unchanged.
- [ ] Yes / [ ] No — Card amount bigger than remaining (if you can type one) → **That is more than what is still to pay.**

---

## 9. Credit (on account)

Do **not** use a real customer. Use `TEST DoNotKeep`.

- [ ] Yes / [ ] No — Ring up a sale → **Credit**.
- [ ] Yes / [ ] No — Cash and Card disappear. Cursor goes to the **customer name** box, not the item box.
- [ ] Yes / [ ] No — Empty name → **Record credit** → refused. Nothing recorded.
- [ ] Yes / [ ] No — New name + optional phone → sale completes. Till shows **Charged to** that name. Sale number shows.
- [ ] Yes / [ ] No — Open **Credit book** → that person owes the sale total.
- [ ] Yes / [ ] No — Same name again (different capitals) → same person, not a duplicate.
- [ ] Yes / [ ] No — Split: part **Cash**, rest **Credit** → book shows only the credit part. Cash is in the drawer.
- [ ] Yes / [ ] No — Manager sets a **limit** lower than what they already owe + the next loaf.
- [ ] Yes / [ ] No — Credit **over** their limit → till stops. Asks for manager name and PIN. Does not record yet.
- [ ] Yes / [ ] No — Wrong manager PIN / cashier PIN → still over the limit. Nothing recorded.
- [ ] Yes / [ ] No — Right manager → sale goes through. **Audit log**: **Let past credit limit**.
- [ ] Yes / [ ] No — Credit **on** the limit (exactly) → allowed, no manager.
- [ ] Yes / [ ] No — Clear the test limit when this section is done (or you will keep hitting it).

---

## 10. EFT, discount, round down, giveaway (More)

- [ ] Yes / [ ] No — **More** is a separate page. Cash / Card / Credit stay on the till.
- [ ] Yes / [ ] No — Small **Round down** with no manager → remaining drops. Receipt can show rounding. **Audit log does not get a rounding line.**
- [ ] Yes / [ ] No — Round down of R20 or more → asks for a manager. Without one, refused.
- [ ] Yes / [ ] No — Discount with **no reason** → refused.
- [ ] Yes / [ ] No — Large discount without manager PIN → refused.
- [ ] Yes / [ ] No — Discount with reason + manager (when over R20) → remaining drops. **Audit log** gets a **Discount** line (amount, reason, who).
- [ ] Yes / [ ] No — Small discount (under R20) with reason, no manager → takes. Audit still gets the discount line.
- [ ] Yes / [ ] No — **Giveaway** with reason (manager if R20+) → sale can settle with no payment. Stock of that item goes **down**. History: **Giveaway**.
- [ ] Yes / [ ] No — **EFT** from More records as EFT, not cash in the drawer. Day’s figures later shows **EFT today**.

---

## 11. Hold and recall

- [ ] Yes / [ ] No — Add items → **More → Hold**. Cart clears. Person can wait. Held sale listed on More.
- [ ] Yes / [ ] No — Start a second sale, then hold that too. Two held sales listed.
- [ ] Yes / [ ] No — Recall the first held sale → original lines come back.
- [ ] Yes / [ ] No — Recall must not dump on top of a live cart → **Hold or void this sale before recalling another.**
- [ ] Yes / [ ] No — Restart the till process (console Ctrl+C, start again, sign in).
- [ ] Yes / [ ] No — Held sales are still there. Recall still works.
- [ ] Yes / [ ] No — A live cart you did **not** hold is gone. That is correct.

---

## 12. Void the cart vs void a completed sale

- [ ] Yes / [ ] No — Items in the cart → **More → Void sale** → cart empty, **no** sale in Past sales. Stock unchanged. **Audit log**: **Sale cleared** (your name, items, amount).
- [ ] Yes / [ ] No — Void sale on an **empty** cart → nothing new on the audit log.
- [ ] Yes / [ ] No — Complete a cash sale → **More → Void this sale** (this is only the **last** sale; older sales use Return).
- [ ] Yes / [ ] No — No reason → refused. Sale stays complete. Stock unchanged.
- [ ] Yes / [ ] No — Cashier name/PIN in the manager boxes → refused.
- [ ] Yes / [ ] No — Wrong manager PIN → refused.
- [ ] Yes / [ ] No — Reason + manager name + PIN → sale **VOID**. Past sales still readable, marked VOID.
- [ ] Yes / [ ] No — Receipt says **VOID** and the reason.
- [ ] Yes / [ ] No — Stock for those lines comes back once.
- [ ] Yes / [ ] No — Void the same sale again → already voided. Stock does not come back a second time.
- [ ] Yes / [ ] No — Tap Void twice quickly on a completed sale → still only one void, stock once.

---

## 13. Past sales, reprint, returns

- [ ] Yes / [ ] No — **Past sales** lists today's sales with number, time, total, who, Complete or VOID. Filtering by **Or show a day** shows all sales from that date.
- [ ] Yes / [ ] No — **Find a sale** with a real number → opens it.
- [ ] Yes / [ ] No — Find a number that does not exist → **No sale with that number.**
- [ ] Yes / [ ] No — **Receipt** on a past sale → reprint matches the original. Always English.
- [ ] Yes / [ ] No — Weighed line on a receipt shows weight and price per kg.
- [ ] Yes / [ ] No — Discount on a receipt shows as a minus.
- [ ] Yes / [ ] No — **Return** with no reason → refused.
- [ ] Yes / [ ] No — Return with no manager → refused.
- [ ] Yes / [ ] No — Return 1 of 3 sold → money back. Original sale still shows 3 sold. Stock +1.
- [ ] Yes / [ ] No — Return more than sold → refused.
- [ ] Yes / [ ] No — Return again until none left, then one more → refused.
- [ ] Yes / [ ] No — Return from a **VOID** sale → refused.
- [ ] Yes / [ ] No — Return from a **card** sale → must choose **Cash from the drawer** or **Back on the card machine**.
- [ ] Yes / [ ] No — Card return **to the machine** → cash-up does **not** expect less cash. Card expected goes down.
- [ ] Yes / [ ] No — Return from a **credit** sale → comes off the customer’s balance, not out of the drawer. History: **Void of sale**.

---

## 14. Credit book

- [ ] Yes / [ ] No — **Add customer** (manager): name, phone, address, optional limit → listed, owes R0.
- [ ] Yes / [ ] No — Same name twice → **That name is already in the book.**
- [ ] Yes / [ ] No — Cashier can add a customer **without** a limit. With a limit → refused.
- [ ] Yes / [ ] No — Edit phone / address → **Save details** → saved.
- [ ] Yes / [ ] No — **They took** (manager) R100 → owes R100. History shows it with the manager’s name.
- [ ] Yes / [ ] No — Cashier **They paid** R40 → owes R60.
- [ ] Yes / [ ] No — Pay **more** than they owe → **That is more than they owe.** Balance unchanged.
- [ ] Yes / [ ] No — Cashier cannot fill **Date on the paper**. Manager can.
- [ ] Yes / [ ] No — Manager **They took** with a paper date 40 days ago → that date on the line. Audit: **Old credit written in**.
- [ ] Yes / [ ] No — Paper date tomorrow → refused.
- [ ] Yes / [ ] No — Credit list ageing columns: 0–7, 8–30, 31–60, over 60. Payments clear the **oldest** first. Bottom row **Whole book** adds up.
- [ ] Yes / [ ] No — **Statement** → shop name, customer, every line oldest first, running balance, ageing, total owed. Print has no buttons on the paper.
- [ ] Yes / [ ] No — Delete someone who still owes → refused.
- [ ] Yes / [ ] No — Delete someone at R0 (tick the confirm box) → gone from the list. Old sales keep the name.
- [ ] Yes / [ ] No — Delete without ticking the box → refused.

---

## 15. Products, shelf prices, settings

- [ ] Yes / [ ] No — Manager: **New product** with name, price, barcode → saved, scans.
- [ ] Yes / [ ] No — Same barcode on a second product → refused.
- [ ] Yes / [ ] No — Second barcode on the same product → both scan to it.
- [ ] Yes / [ ] No — Cashier: Products shows the list only, no **New** and no **Edit**. Typing `/products/new` → not allowed. Quick add from the till still works.
- [ ] Yes / [ ] No — Manager **can** change the price on the product form. Audit: **Price change** old → new.
- [ ] Yes / [ ] No — Owner **Change prices** screen: find a product, change it, recorded. Manager does not have this link.
- [ ] Yes / [ ] No — **Deactivate** → not found when scanned or searched. Old sales still show it. **Show deactivated** → **Reactivate** → scans again.
- [ ] Yes / [ ] No — Scan a deactivated barcode from the till → Quick add warns it was deactivated. Last price shown.
- [ ] Yes / [ ] No — Owner **Load from a list**: three good lines (name, price) → three products.
- [ ] Yes / [ ] No — A list whose first line is only name and price → the products are added.
- [ ] Yes / [ ] No — Import line with a barcode already in the shop → whole list refused. Price unchanged.
- [ ] Yes / [ ] No — Import line with price `abc` → whole list refused.
- [ ] Yes / [ ] No — Pack: single linked to a pack of 20 at R43.00 → **Unit cost R2.15**. On **Stock → Single**, **Open packs** opens 1 pack → pack stock −1, single stock +20.
- [ ] Yes / [ ] No — Owner **Shop settings** (on the top bar under **Shop**): shop name, address, paper 58 or 80, manager PIN threshold → Save. **Categories & markups** adds/updates category default markup percentages.
- [ ] Yes / [ ] No — Cashier / manager opening Shop settings → refused.
- [ ] Yes / [ ] No — Manager: **Purchases → Capture supplier invoice**: enter supplier, invoice number, packs, pack size, cost/pack → stock increases, unit cost updates, and items under 10% margin show in **Margin alerts**.
- [ ] Yes / [ ] No — Manager: Products → **Tiles** → put Sweets first → the till shows the tile grid under the item box in that order. Tap a tile → added.

---

## 16. Stock

- [ ] Yes / [ ] No — Cashier can **see** stock levels. Receive / count / write-off / order-more → refused.
- [ ] Yes / [ ] No — Manager **Receive delivery** 12 bread → on hand up 12. History: Delivery, their name.
- [ ] Yes / [ ] No — Weighed receive `2.5` tomatoes → up 2.500 kg.
- [ ] Yes / [ ] No — Receive `abc` or `1.5` on an each item → refused.
- [ ] Yes / [ ] No — **Count stock** to a different number, with a reason → level becomes the count. History: Count.
- [ ] Yes / [ ] No — **Damaged or expired** with no reason → refused.
- [ ] Yes / [ ] No — Damaged with reason → down, recorded as Damaged (not Personal).
- [ ] Yes / [ ] No — **Personal use** with reason → down, recorded as Personal, separate from Damaged.
- [ ] Yes / [ ] No — Sell more than is on hand → sale still goes through. Level can show a minus. Nothing hides it.
- [ ] Yes / [ ] No — A completed sale takes stock. A void / return puts it back.
- [ ] Yes / [ ] No — **Order more at** 5 on bread → saved. **Low stock** lists bread when on hand is 5 or under. Coke with a high level stays off the list.
- [ ] Yes / [ ] No — Empty the order-more box → bread leaves the low-stock list.
- [ ] Yes / [ ] No — Two items low: the one sold more in the last 4 weeks is first.
- [ ] Yes / [ ] No — Print low stock → clean list, no buttons on the paper.

---

## 17. Cash to the safe and cash-up

Write the numbers. Example day: float 500, cash sale 17.50, card sale 32.00, cash return 10, drop 200 → expected cash **R307.50**, expected card **R32.00**.

- [ ] Yes / [ ] No — **Cash to the safe**, wrong manager PIN → refused. Nothing recorded.
- [ ] Yes / [ ] No — Cashier as the person watching → refused.
- [ ] Yes / [ ] No — Manager watching with **their own** PIN (same person signed in) → **The person watching must be somebody else.**
- [ ] Yes / [ ] No — Cashier + manager watching with the right PIN → recorded. Audit: **Cash to the safe**, amount, witness.
- [ ] Yes / [ ] No — Cashier **Cash up**: **no** expected cash, **no** float, **no** card-should-say. Blind count.
- [ ] Yes / [ ] No — Counted filled, card box empty → refused. Shift still open.
- [ ] Yes / [ ] No — Counted + card machine total → **The count is saved and a manager will check it.** Cashier is **not** shown the difference.
- [ ] Yes / [ ] No — Manager **Audit log → Open cash-up** → expected, counted, difference, card expected/counted/difference, **Who did what**.
- [ ] Yes / [ ] No — Count R10 short → manager sees **−R10.00**. Cashier saw nothing.
- [ ] Yes / [ ] No — Card total R1 short → card difference **−R1.00**.
- [ ] Yes / [ ] No — Manager doing cash-up themselves **does** see expected on the form.

---

## 18. Day’s figures and audit log

- [ ] Yes / [ ] No — Manager **Day’s figures** today → takings, sales count, cash / card / EFT / credit today, returned, adjustments, cash-up. **Last 7 days**, **Last 30 days**, and **Price changes** tabs show period profit/margin, credit flow, supplier spend, slow movers, and price history.
- [ ] Yes / [ ] No — Pick a day the till was not opened → **No till was opened this day.**
- [ ] Yes / [ ] No — Cashier opening Day’s figures or Audit log → refused.
- [ ] Yes / [ ] No — Audit log is in words (not codes). Right person on each line.
- [ ] Yes / [ ] No — Present: price change, void, discount, credit limit, over the limit, backdated credit, cash up (with Open cash-up), cash to the safe, taken off the sale, sale cleared, people changes, USB copy (after 20).
- [ ] Yes / [ ] No — **Nothing** on the log shows a PIN, a USB passphrase, or a whole customer record.

---

## 19. People and PIN (owner)

- [ ] Yes / [ ] No — **Change my PIN** (under **More**): switch language to Gujarati (`gu` / `gu-Latn`) or Hindi (`hi` / `hi-Latn`) → screens switch language; printed receipts stay strictly English. Switch back to English.
- [ ] Yes / [ ] No — **Change my PIN**: current right, new twice → saved. Old PIN dead, new works. Change it back.
- [ ] Yes / [ ] No — Wrong current PIN → nothing changes.
- [ ] Yes / [ ] No — New PIN `1111`, `1234`, `4321`, `1212`, `123` → each refused.
- [ ] Yes / [ ] No — New and again do not match → refused.
- [ ] Yes / [ ] No — **People**: add a cashier with a proper PIN → they can sign in.
- [ ] Yes / [ ] No — Name already in use → refused.
- [ ] Yes / [ ] No — Change their role to manager → they can open Day’s figures.
- [ ] Yes / [ ] No — Reset their PIN → old fails, new works. Audit shows PIN changed, **no digits**.
- [ ] Yes / [ ] No — Retire → cannot sign in. Past sales still show their name. Bring back → can sign in.
- [ ] Yes / [ ] No — Retire the last owner, or make them a manager → refused. The shop needs an owner.

---

## 20. USB backup and restore (owner)

- [ ] Yes / [ ] No — Short passphrase → refused (need 12+ characters).
- [ ] Yes / [ ] No — Two passphrases that do not match → nothing copied.
- [ ] Yes / [ ] No — Drive letter that does not exist → **That drive cannot be found.**
- [ ] Yes / [ ] No — Real USB + 12+ character passphrase → copied. File `spaza-backups\pos-….db.enc`. Audit: **Copied to USB**. Light can go green.
- [ ] Yes / [ ] No — Open the `.enc` file in Notepad → gibberish. No customer names.
- [ ] Yes / [ ] No — Folder `backups` gets a `pos-….db.enc` at start and about every hour while the till is open (needs `BACKUP_PASSPHRASE` in `.env`). Open one in Notepad → gibberish.
- [ ] Yes / [ ] No — No `BACKUP_PASSPHRASE` → the health light is red: the newest backup is not encrypted.
- [ ] Yes / [ ] No — Close the till. `npm run restore-db backups\pos-<newest>.db.enc` with the `BACKUP_PASSPHRASE` → integrity ok. A `before-restore-….db` is made.
- [ ] Yes / [ ] No — Restore the `.enc` with the **right** passphrase (hidden while typing) → restores.
- [ ] Yes / [ ] No — Wrong passphrase → refused. Live data unchanged.
- [ ] Yes / [ ] No — Restore a file that is not there → refused. Shop untouched.
- [ ] Yes / [ ] No — A brand-new copy (no `data` folder, no `BACKUP_PASSPHRASE`) opens on **Set up the till**. Different PINs, an obvious PIN, different or short passphrases → each refused, nobody made.
- [ ] Yes / [ ] No — Fill it in properly → sign-in screen, the owner signs in. `/setup` now goes to sign-in.
- [ ] Yes / [ ] No — No `BACKUP_PASSPHRASE`: owner → **USB backup** → **Hourly backups**, a 12+ character passphrase twice → **Done**. The next hourly backup is `.db.enc`. Opening the screen again says it **cannot be changed here**.

---

## 21. Printer, scanner, drawer (this PC)

- [ ] Yes / [ ] No — Scan 20 items as fast as you can → every one lands, none doubled.
- [ ] Yes / [ ] No — Scan into the add box → adds without an extra tap.
- [ ] Yes / [ ] No — Creased barcode → right product or nothing. Never the wrong product.
- [ ] Yes / [ ] No — Print a receipt → prints and cuts.
- [ ] Yes / [ ] No — Printer off / paper out → sale still recorded. Reprint later works.
- [ ] Yes / [ ] No — Cash sale with receipt → drawer opens **if** the printer driver is set to kick it. The till does not send its own drawer command. Opened? ______
- [ ] Yes / [ ] No — Every till and More button hittable with a finger first time. Total and change readable from where you stand.

---

## 22. No internet, power, security

- [ ] Yes / [ ] No — Unplug network / Wi-Fi off. One cash, one card, one credit → same as with internet. Nothing waits.
- [ ] Yes / [ ] No — Phone on shop Wi-Fi (and guest Wi-Fi) cannot open `http://<this-PC>:3000`.
- [ ] Yes / [ ] No — Restart the PC, sign in to Windows → till opens by itself. Land on Sign in.
- [ ] Yes / [ ] No — Start the till again while it is already open → no crash. First copy keeps working.
- [ ] Yes / [ ] No — UPS: pull the wall plug 30 seconds while selling → till keeps running.
- [ ] Yes / [ ] No — BitLocker / device encryption on. Recovery key **not** in the shop. Windows password on. Remote Desktop off. Firewall on.
- [ ] Yes / [ ] No — Idle: leave signed in, touch nothing 61 minutes → back to Sign in. (Start this, then do other ticks.)
- [ ] Yes / [ ] No — Nobody knows anyone else’s PIN.

---

## Known gaps (not a No)

These are not built yet (Phase 6 / hardware). Do not fail the till for them.

- No cloud backup or remote phone dashboard yet (Phase 6).
- Printer status is not on the health light (receipts print via browser).

---

## If anything was No

| Section | What you did | What happened |
|---|---|---|
| | | |
| | | |
