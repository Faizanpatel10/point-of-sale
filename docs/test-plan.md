# Test plan

Everything to test before go-live, and again after any big change. Work through it with two people: one does, one reads and ticks. Write the date and your initials at the end of each section.

**Follow-along script** (same tests, read out loud while doing them): [testing-script.md](testing-script.md).

**Pass** = what happened matches *Expected* exactly. Anything else is a **fail**: write down what you did, what you saw, and the time, in the failure log at the end. Do not fix and carry on; a fail is reported first.

Sections marked **(live PC)** must be done on the shop's own till PC with its own hardware. Everything else is done on the **test copy**.

---

## 0. Before you start

### 0.1 Make a test copy (never test on the shop's real data)

1. Copy the whole till folder to `C:\till-test`.
2. In `C:\till-test`, delete the `data` and `backups` folders **of the copy** (not the real ones).
3. Edit `C:\till-test\.env` to say `PORT=3001` and `BACKUP_PASSPHRASE=` followed by a test passphrase of 12 or more characters (not the shop's real one). Write it down for §15.
4. In PowerShell in `C:\till-test`, create the test people. Each one asks for the PIN twice and does not show it while you type; the PIN is never put on the command line, because PowerShell keeps a history of it:
   ```
   npm run add-user -- "Olivia" owner      (PIN 4917)
   npm run add-user -- "Mandla" manager    (PIN 2580)
   npm run add-user -- "Mpho" manager      (PIN 3691)
   npm run add-user -- "Carol" cashier     (PIN 7413)
   npm run add-user -- "Sipho" cashier     (PIN 8520)
   ```
5. Start it: `npm start`, then open `http://127.0.0.1:3001` in the browser.
6. Sign in as Olivia → **Settings**: shop name `Test Spaza`, an address, paper width.
7. Products (Olivia → **Products → Add**), each with a barcode you can scan or type:

   | Name | Sell by | Price | Barcode |
   |---|---|---|---|
   | Brown bread | Each | 17.50 | a real loaf's barcode |
   | Coke 2L | Each | 32.00 | a real bottle's barcode |
   | Tomatoes | Weight | 35.00 per kg | none |
   | Sweets | Each | 1.00 | none (put it on the tile grid) |

8. Stock (Mandla → **Stock**): receive 20 bread, 24 Coke, 10 kg tomatoes, 100 sweets.
9. Open the till for the testing: Carol → **More → Open till**, float `0`. The till takes no money while it is not open. Before starting section 12, cash up this shift (Carol → **More → Cash up**, any count), so section 12 starts with a fresh one.

### 0.2 The automated tests

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 0.2.1 | Whole suite | In the real till folder: `npm test` | Ends with `fail 0`. Write down the `tests` number: ______ | |
| 0.2.2 | Automated Python E2E | In the real till folder: `python3 scripts/e2e_setup.py --verify` | Runs isolated first-run setup, categories, products, purchases, break-pack, sales, credit, reports, multi-language switch, and cash-up; ends with `E2E SETUP & VERIFICATION PASSED` | |
| 0.2.3 | Assisted deploy script | In a temp folder: `python3 scripts/deploy_setup.py --non-interactive --dir <temp> --passphrase "<12+ chars>" --skip-install --push --dry-run` | Ends with `DEPLOY CONFIG WRITTEN`. Prints a private `gh repo create` and `git push`. Does not print the passphrase. `.env` is mode `600` and is not part of the push. `docs/` is. | |

---

## 1. Starting the till (live PC)

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 1.1 | Starts by itself | Restart the PC, sign in to Windows | The till opens in the browser without anyone starting it | |
| 1.2 | Only one copy | Double-click the start script again while the till is open | No error on screen; the till keeps working | |
| 1.3 | No home page | Type `127.0.0.1:3000` in the address bar | Goes to the sign-in screen | |
| 1.4 | Works with no internet | Unplug the network cable / turn Wi-Fi off. Do sections 3 to 5 for one sale of each kind | Everything works exactly the same. Nothing waits or spins | |
| 1.5 | Not reachable from the Wi-Fi | On a phone on the shop Wi-Fi, open `http://<till PC address>:3000` | Does not open | |

---

## 2. Signing in, PINs and people

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 2.1 | Right PIN | Sign in as Carol / 7413 | The till opens. Carol's name is on what she does | |
| 2.2 | Wrong PIN | Carol / 7412 | Refused. It does **not** say whether the name or the PIN was wrong | |
| 2.3 | Unknown name | Nobody / 1234 | Same message as 2.2 | |
| 2.4 | Name in other case | carol / 7413 | Signs in | |
| 2.5 | Lockout | Five wrong PINs in a row, then the right one | The right one is refused for one minute, then works | |
| 2.6 | Sign out | **More → Sign out**, then press the browser's Back | Back at sign-in; the till does not open without signing in | |
| 2.7 | Idle lock | Sign in, touch nothing for 61 minutes, then tap anything | Sent to sign-in | |
| 2.8 | Not idle | Use the till at least every 50 minutes for 2 hours | Never signed out | |
| 2.9 | Change own PIN | Carol → **Change my PIN**: current 7413, new 7531 twice | Saved. Old PIN no longer works, new one does. Change it back | |
| 2.10 | Wrong current PIN | As 2.9 with current PIN 0000 | Refused, nothing changes | |
| 2.11 | Obvious PINs refused | Try new PIN 1111, 1234, 4321, 1212, 9876, 123 | Each refused with a message | |
| 2.12 | PINs don't match | New 7531, again 7532 | Refused | |
| 2.13 | Add a person | Olivia → **People**: add "Thandi", cashier, PIN 6248 twice | Thandi can sign in | |
| 2.14 | Name taken | Add "carol" | Refused: the name is in use | |
| 2.15 | Change role | Make Thandi a manager | She can now open **Day's figures** | |
| 2.16 | Reset a PIN | Set Thandi's PIN to 6842 | Old PIN fails, new works. The audit log shows the change, **no PIN on it** | |
| 2.17 | Retire | Retire Thandi | She cannot sign in. Her past sales still show her name | |
| 2.18 | Restore | Restore Thandi | She can sign in again | |
| 2.19 | Last owner | Try to retire Olivia, and to make Olivia a manager | Both refused: the shop needs an owner | |
| 2.20 | Add-user script | `npm run add-user -- "Test" cashier`, type 1234 twice | Refused: too easy to guess | |
| 2.21 | No PIN on the command line | `npm run add-user -- "Test" 6248 cashier` | Refused: do not put the PIN on the command line. Nobody is added | |

---

## 3. Who can do what

Sign in as each person and try each thing. **✓** = allowed, **✗** = refused (a "not allowed" page, or the link is not there).

| ID | Try to… | Carol (cashier) | Mandla (manager) | Olivia (owner) | ✓ |
|---|---|:-:|:-:|:-:|---|
| 3.1 | Sell and take payment | ✓ | ✓ | ✓ | |
| 3.2 | Open **Day's figures** | ✗ | ✓ | ✓ | |
| 3.3 | Open **Audit log** | ✗ | ✓ | ✓ | |
| 3.4 | Open **Prices** | ✗ | ✗ | ✓ | |
| 3.5 | Open **People** | ✗ | ✗ | ✓ | |
| 3.6 | Open **Settings** | ✗ | ✗ | ✓ | |
| 3.7 | Open **USB backup** | ✗ | ✗ | ✓ | |
| 3.8 | **Products → Load from a list** | ✗ | ✗ | ✓ | |
| 3.9 | Change a price on the product form | ✗ | ✓ (recorded) | ✓ (recorded) | |
| 3.9a | **Products → New**, edit a product, deactivate, **Tiles** (Carol: no New link or Edit buttons; typing `/products/new` is refused) | ✗ | ✓ | ✓ | |
| 3.9b | Add an unknown barcode from the till (quick-add) | ✓ | ✓ | ✓ | |
| 3.10 | Receive / count / write off stock | ✗ | ✓ | ✓ | |
| 3.11 | Set "Order more at" | ✗ | ✓ | ✓ | |
| 3.12 | Credit: **They took**, set limit, delete customer | ✗ | ✓ | ✓ | |
| 3.13 | Credit: record a payment | ✓ | ✓ | ✓ | |
| 3.14 | Credit: payment with a paper date | ✗ | ✓ | ✓ | |
| 3.15 | See expected cash at cash-up | ✗ | ✓ | ✓ | |
| 3.16 | Type a web address for a refused page directly (e.g. `/users`) | ✗ | — | — | |
| 3.17 | Open any page while signed out (e.g. `/stock`, `/credit`, `/checks`) | sent to sign-in | | | |

---

## 4. Adding items to a sale

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 4.1 | Scan | Scan the bread | One line, R17.50, total R17.50, "1 item" | |
| 4.2 | Scan twice | Scan the bread again | Still one line, qty 2, R35.00 | |
| 4.3 | Search | Type `cok`, pick Coke 2L | Added | |
| 4.4 | Tile | Tap the Sweets tile under the item box | Added at R1.00 | |
| 4.5 | Typed price | Type `45` | A line "Item" at R45.00 | |
| 4.6 | Long number is a barcode | Type `600123` (six digits, not a real barcode) | Treated as an unknown barcode, **not** as R600,123 | |
| 4.7 | Weighed | Search Tomatoes, type `1.35` | 1.350 kg × R35.00 = **R47.25** | |
| 4.8 | Bad weight | Tomatoes, type `abc` | Refused with a message; nothing added | |
| 4.9 | Change qty | Bread line → 3 → **Change** | Qty 3, R52.50 | |
| 4.10 | Qty with a decimal | Bread line → `2.9` | Refused; line unchanged (never quietly 2) | |
| 4.11 | Remove a line | **Remove** on Coke | Gone from the sale. Audit log: **Taken off the sale**, Coke, your name | |
| 4.12 | Unknown barcode | Scan something not in the shop | Quick-add box: name, cost, price. Fill in, save. Back on the sale with it added | |
| 4.13 | Quick-add has no tax field | Open quick-add for a new barcode | No tax field. Saving with a name and a price works | |
| 4.14 | Line numbers | Add 4 different items | Lines numbered 1–4, item count correct | |
| 4.15 | Price cut, small | Bread line → price 16.00 | Accepted without a manager | |
| 4.16 | Price cut, R20 or more | Coke line qty 1 → price 10.00 | Asks for manager name and PIN. Carol's own PIN refused; Mandla's accepted | |
| 4.17 | Price up | Bread → 20.00 | Accepted, no manager needed | |
| 4.18 | Two people, one PC | Carol scans bread. In a second browser (or after signing out), Sipho signs in and scans Coke. Carol signs back in | Sipho's sale has only Coke. Carol's sale still has only her bread | |
| 4.19 | Held sale is shared | Carol rings up bread and taps **Hold**. Sipho signs in → **More** → recall it | Sipho's till has the bread | |
| 4.20 | Cut price, then more of them | Fresh sale, one bread → price 16.00 (R1.50 off), then qty 20 | Qty refused: the price was cut, set it again so a manager can sign. Line unchanged | |
| 4.21 | Scan onto a cut-price line | Bread at 16.00, scan another bread | A second line at R17.50, not 2 at R16.00 | |
| 4.22 | Qty down is noted | Bread qty 3 → 1 | Audit log: **Taken off the sale**, bread × 2, your name | |
| 4.23 | Take off after part paid | R50 sale, `30` **Cash**, then remove the line | Refused: part is already paid, void the sale and ring it again | |

---

## 5. Taking payment

Start each test with an empty sale and one loaf (R17.50) unless it says otherwise.

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 5.1 | Cash, change | Type `20`, **Cash** | Change **R2.50**. Sale number shown. **Next customer** clears the screen | |
| 5.2 | Cash, exact | **Exact**, then **Cash** | Exact fills in R17.50 (the amount due, rounded to 5c). Change R0.00 | |
| 5.3 | Cash, nothing typed | Just **Cash** | Asks how much the customer gave; no sale recorded | |
| 5.4 | Cash, unreadable | Type `abc`, **Cash** | Refused; sale still on screen | |
| 5.5 | Card, approved | **Card**, then **Yes** | Sale complete, paid by card | |
| 5.6 | Card, declined | **Card**, then **No** | Back to the sale, nothing recorded, can pay another way | |
| 5.7 | No surcharge | Pay R17.50 by card | Total stays R17.50. **No surcharge anywhere**, on screen or receipt | |
| 5.8 | Split | R50 of goods: type `20` **Cash**, then **Card** → **Yes** | Cash R20 + card R30. Receipt shows both | |
| 5.9 | Over-pay by card | Card amount `200` on a R17.50 sale | Refused: more than what is still to pay | |
| 5.10 | EFT | **More → EFT** | Sale complete, paid EFT | |
| 5.11 | Credit, new customer | **Credit**: Cash and Card disappear; type name "Test Customer", phone, **Record credit** | Refused: the name is not in the credit book, asks for a manager. Mandla types name and PIN, **Record credit**: sale complete, "Charged to Test Customer", balance R17.50. Audit log: **Credit account opened**, Mandla | |
| 5.12 | Credit, no name | **Credit**, **Record credit** with no name | Refused: needs the name | |
| 5.13 | Credit, part | R50 sale: `20` **Cash**, then **Credit** for the rest | R30 on their account, R20 in the drawer | |
| 5.14 | Over limit, no manager | Give Test Customer a R20 limit (Mandla). Sell them R17.50 on credit again | Refused: over the limit, asks for a manager | |
| 5.15 | Over limit, wrong PIN | As 5.14, Mandla / 0000 | Refused; still over the limit | |
| 5.16 | Over limit, cashier PIN | As 5.14, Carol / 7413 | Refused | |
| 5.17 | Over limit, allowed | As 5.14, Mandla / 2580 | Sale goes through. Audit log: **over the limit**, sale number, amount, limit, Mandla | |
| 5.18 | Double tap | Tap **Cash** twice quickly | One sale, not two (check **Past sales**) | |
| 5.19 | Sale numbers | Do three sales | Numbers go up by one, no gaps, no repeats | |
| 5.20 | Misspelt name | **Credit** to "Test Custmer", no manager | Refused: not in the credit book. Nothing recorded | |

---

## 6. Money off, holding and clearing

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 6.1 | Round down | R17.50 sale → **More → Round down** 0.50 → Cash `17` | Complete. Receipt: Rounding −R0.50 | |
| 6.2 | Round down, R20+ | Round down `20` | Asks for a manager | |
| 6.3 | Discount, no reason | **More** → amount 2 → **Discount** with no reason | Refused: needs a reason | |
| 6.4 | Discount, small | Amount 2, reason "dented", **Discount** | Accepted without manager. Audit log: discount, R2, "dented" | |
| 6.5 | Discount, R20+ | Amount 25, reason, no manager | Refused. With Mandla's PIN: accepted, Mandla's name on it | |
| 6.6 | Giveaway | Amount 17.50, reason "bread for Gogo", **Giveaway** | Sale completes at R0 to pay. Stock goes down by one | |
| 6.7 | Hold | Bread on screen → **More → Hold** | Screen empty. Held sale listed on More | |
| 6.8 | Recall | **Recall** it | Bread back on screen | |
| 6.9 | Hold survives restart | Hold a sale, close and restart the till | The held sale is still there to recall | |
| 6.10 | Recall with a sale on screen | Coke on screen, try **Recall** | Refused: hold or void this one first | |
| 6.11 | Clear the sale | Bread on screen → **More → Void sale** | Screen empty, nothing sold. Audit log: **Sale cleared**, 1 item, R17.50, your name | |
| 6.12 | Clear an empty sale | **Void sale** with nothing on screen | Nothing on the audit log | |
| 6.13 | Small amounts add up | R50 sale: discount 15 (reason), then discount 10 (reason) | First accepted; second asks for a manager (R25 off in all) | |
| 6.14 | Price cut and discount add up | Coke 32.00 → price 20.00 (R12 off), then discount 10 | Discount asks for a manager | |

---

## 7. Receipts

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 7.1 | Contents | Print a receipt for a split cash + card sale | Shop name and address at the top; sale number and date/time; cashier; each line with qty and price; total; each payment; change. No tax wording | |
| 7.2 | Weighed line | Receipt with tomatoes | Shows grams and price per kg | |
| 7.3 | Adjustments | Receipt with a discount | Discount shown as a minus, with the right amount | |
| 7.4 | Always English | Switch your language under **More → Change my PIN** to Gujarati (`gu` / `gu-Latn`) or Hindi (`hi` / `hi-Latn`), then print a receipt | Till UI changes language, receipt stays strictly English | |
| 7.5 | Reprint | **Past sales** → a sale → **Receipt** → Print | Same as the original | |
| 7.6 | Void stamp | Receipt for a voided sale | `*** VOID ***` and the reason | |
| 7.7 | No shop name | (Test copy) clear the shop name in Settings | Receipt says SET SHOP NAME IN SETTINGS, never blank. Put it back | |
| 7.8 | Long address | 80-character address | Wraps onto the next line, no words cut | |
| 7.9 | Paper width | Settings: 58 mm, then 80 mm | Lines fit the paper each time (live PC) | |
| 7.10 | No tax wording | A receipt under R5,000, then one over R5,000 (Coke, qty `160`) | Neither receipt says tax, VAT, or a customer block. The large sale pays with the same Cash, Card and Credit buttons | |

---

## 8. Voids and returns

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 8.1 | Void, no reason | Finish a sale → **More → Void this sale** with no reason | Refused | |
| 8.2 | Void, no manager | Reason, no manager PIN | Refused | |
| 8.3 | Void | Reason "rang twice", Mandla's PIN | Sale marked VOID in **Past sales**. Still readable. Audit log: void, reason, Mandla | |
| 8.4 | Void twice | Void the same sale again | Refused: already void | |
| 8.5 | Void and stock | Void a bread sale | Stock goes back up by one | |
| 8.6 | Return part | **Past sales** → a 3-bread sale → **Return** 1, reason, manager | R17.50 back. Original sale still shows 3 sold. Stock +1 | |
| 8.7 | Return, no reason | As 8.6 with no reason | Refused | |
| 8.8 | Return more than sold | Return 4 of 3 | Refused | |
| 8.8b | Return twice | Return 2 of 3, then 2 more of the same | Second one refused: only 1 left to return | |
| 8.8c | Return a void | Return from a voided sale | Refused | |
| 8.9 | Card sale returned | Return from a card sale | Must choose **Cash from the drawer** or **Back on the card machine** | |
| 8.10 | Card return to the machine | Choose **Back on the card machine** | Cash-up does **not** expect less cash; card expected goes down | |
| 8.11 | Credit sale returned | Return from a credit sale | Comes off the customer's balance, not out of the drawer | |
| 8.11b | Part-credit sale returned | R50 sale: R20 cash, R30 credit. Return it all | R30 comes off the customer's balance; R20 out of the drawer. The sale's page says so: "Returned … R20.00 Cash from the drawer" and "R30.00 Off the customer's account" | |
| 8.11c | Void after a return | Return 1 bread from a sale, then try to void that sale | Refused: goods already returned, return the rest instead | |
| 8.11d | Return shown on the sale | Open the sale from 8.6 in **Past sales**; then **Print** | The page says "Returned", the time, "R17.50 Cash from the drawer". The printed receipt does not show it | |
| 8.12 | Find a sale | **Past sales → Find a sale**, type the number | Opens it. A number that doesn't exist: "No sale with that number" | |

---

## 9. Credit book

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 9.1 | Add customer | Mandla → **Credit → Add**: name, phone, address, limit R500 | Listed with balance R0 | |
| 9.2 | Cashier adds customer | Carol → **Credit → Add** | No limit box. Saved with a limit of R0: a credit sale to them asks for a manager until Mandla sets a limit | |
| 9.3 | Edit details | Change the phone | Saved | |
| 9.3b | Cashier renames | Carol → change a customer's name | Refused. The name box cannot be changed by a cashier | |
| 9.4 | They took | Mandla → **They took** R100 | Balance R100. History shows it with Mandla's name | |
| 9.5 | Payment | Carol → payment R40 | Balance R60 | |
| 9.6 | Part payments | Three payments of R10 | Balance down R30, each line in the history | |
| 9.7 | Pay more than owed | Payment R10 larger than the balance | Refused: **That is more than they owe.** Balance unchanged | |
| 9.8 | Paper date | Mandla → They took R25, paper date 40 days ago | Shows on that date. Audit log: **backdated** | |
| 9.9 | Future date | Paper date tomorrow | Refused | |
| 9.10 | Nonsense date | Paper date `2026-02-30` | Refused | |
| 9.11 | Ageing | After 9.4–9.8: look at the credit list | Amounts sit in the right columns (0–7, 8–30, 31–60, over 60). Payments clear the **oldest** first | |
| 9.12 | Book total | Credit list, bottom row | Adds up every customer's columns | |
| 9.13 | Statement | Customer → **Statement** → Print | Shop name, customer details, every line oldest first with running balance, ageing, total owed. Print button not on paper | |
| 9.14 | Limit | Set limit R50 on someone owing R60 | Next credit sale at the till asks for a manager | |
| 9.15 | No limit | Clear the limit | Credit sales go through again | |
| 9.16 | Delete | Delete a customer who owes nothing | Gone from the list. Their old sales still show their name. Their phone and address are removed | |
| 9.17 | Delete someone who owes | Delete a customer with a balance | Refused: a customer who still owes cannot be removed | |
| 9.19 | Same name twice | Add a second "Test Customer" | Refused: that name is already in the book | |
| 9.18 | Match the paper book | For 5 real customers, compare the till's balance with the paper book | Same, to the cent | |

---

## 10. Stock

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 10.1 | Sale takes stock | Note bread level, sell 2 | Level down 2 | |
| 10.2 | Receive | Mandla → bread → receive 12 | Up 12. History: received, Mandla | |
| 10.3 | Weighed receive | Tomatoes → receive `2.5` | Up 2.500 kg | |
| 10.4 | Count | Bread: count says 30 when till says 28 | Level 30. History: count +2 with reason | |
| 10.5 | Damaged, no reason | Write off 1 with no reason | Refused | |
| 10.6 | Damaged | Write off 1, "squashed" | Down 1, recorded as damage | |
| 10.7 | Personal | Staff take 1, reason | Down 1, recorded as personal, separate from damage | |
| 10.8 | Below zero | Sell more than is in stock | Sale goes through. Level shows a minus (the books disagree with the shelf; nothing hides it) | |
| 10.9 | Bad quantity | Receive `abc`, or `1.5` on an each item | Refused | |
| 10.10 | Order more at | Mandla → bread → Order more at 5 | Saved, shown in the box | |
| 10.11 | Weighed reorder | Tomatoes → Order more at `2` | Means 2 kg | |
| 10.12 | Clear reorder | Empty the box, save | Bread never on the low-stock list | |
| 10.13 | Low stock | Bread at 3 with reorder 5; Coke at 30 with reorder 10 | **Low stock** shows bread, not Coke | |
| 10.14 | Fastest first | Two items low; one sold much more in the last 4 weeks | That one is first | |
| 10.15 | Low stock print | Print the list | Clean printout, no buttons | |

---

## 11. Products and prices

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 11.1 | Add | Add a product with every field | Saved, scans | |
| 11.2 | Same barcode twice | Add another product with the bread's barcode | Refused | |
| 11.3 | Second barcode | Give bread a second barcode | Both scan to bread | |
| 11.4 | Cashier cannot edit | Carol opens Products | List only: no New link, no Edit buttons. Typing the edit address is refused | |
| 11.5 | Manager price | Mandla changes the price | Saved. Price history and audit log show old and new, Mandla | |
| 11.6 | Prices screen | Olivia → **Prices** → change one | Saved, recorded | |
| 11.7 | Deactivate | Deactivate Coke | Not found when scanned or searched; old sales still show it | |
| 11.8 | Reactivate | Reactivate | Scans again | |
| 11.9 | Tiles | Mandla → Products → **Tiles**, change the order | Till grid shows the new order | |
| 11.10 | Import good list | Olivia → **Load from a list**: 3 lines with name and price | 3 products added | |
| 11.11 | Import without a tax column | A list whose first line is only `name,price` | The products are added | |
| 11.12 | Import, barcode exists | A line with the bread's barcode | Whole list refused | |
| 11.13 | Import, bad price | Price `abc` | Whole list refused | |
| 11.14 | Pack links & break-pack | Link a single cigarette to a pack of 20 at R43.00; on **Stock → Single Cigarette**, open 1 pack via **Open packs** | Unit cost R2.15; pack stock drops by 1 and single stock increases by 20 atomically (`Broke a pack`) | |
| 11.15 | Categories & markups | Olivia → **Shop settings → Categories & markups**: add a category with 25% markup; edit a product with a cost in that category | Suggested shelf price displays next to the price box without overwriting it | |
| 11.16 | Manager threshold | Olivia → **Shop settings**: change **Manager PIN needed from** to R15.00 and save | Discounts or price cuts of R15.00+ now require a manager PIN | |
| 11.17 | Supplier invoice & margin alert | Mandla → **Purchases → Capture supplier invoice**: capture 2 packs × 10 bread at R165.00/pack (unit cost R16.50 vs R17.50 shelf price) | Stock increases by 20 (`Delivery`), bread cost updates to R16.50, and bread appears in **Margin alerts** (<10% margin) | |
| 11.18 | Period & price-change reports | Mandla → **Day's figures**: open **Last 7 days**, **Last 30 days**, and **Price changes** tabs | Shows gross profit & margin on costed items, credit issued vs collected, supplier spend, slow-moving stock, and chronological price-change history | |
| 11.19 | Multi-language | On **More → Change my PIN**, switch between `en`, `gu`, `gu-Latn`, `hi`, and `hi-Latn`; verify **People** lets owner set staff language | UI renders in the chosen language/script; receipts always stay English | |

---

## 12. Opening, cash to the safe, cash-up

Do this as one story, start to finish. **Write the numbers down as you go.**

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 12.1 | Open | Carol → **More → Open till** → R500 | Till open | |
| 12.2 | Open twice | **Open till** again | Goes to cash-up instead; one shift only | |
| 12.3 | Bad float | (On a fresh shift) float `abc` | Refused | |
| 12.4 | Sales | Cash sale R17.50; card sale R32.00; cash return R10 (manager) | — | |
| 12.5 | Drop, wrong PIN | **Cash to the safe** R200, Mandla / 0000 | Refused, nothing recorded | |
| 12.6 | Drop, cashier witness | R200, Sipho / 8520 | Refused | |
| 12.7 | Drop, self witness | Sign in as Mandla, drop with Mandla's own PIN | Refused: must be somebody else | |
| 12.8 | Drop | Carol, R200, witness Mandla / 2580 | Recorded. Audit log: Cash to the safe R200, Mandla watching | |
| 12.9 | Blind count | Carol → **Cash up** | **No** expected cash, no float shown, no card figure | |
| 12.10 | Card total blank | Counted 307.50, card blank | Refused; shift still open | |
| 12.11 | Cash up | Counted **R307.50**, card machine **R32.00** | "Count saved, a manager will check it". **No** difference shown to Carol | |
| 12.12 | Manager sees it | Mandla → **Audit log** → Cash up line → **Open cash-up** | Expected cash **R307.50** (500 + 17.50 − 10 − 200), counted 307.50, difference R0.00. Card should say R32.00, counted 32.00, difference R0.00 | |
| 12.13 | Who did what | Same page | Carol: 2 sales, 1 return (R10)… matches what you did. Mandla: what he allowed | |
| 12.14 | Short | Next shift: count R10 less than expected | Difference **−R10.00** for the manager; Carol sees nothing | |
| 12.15 | Card short | Card total R1 less | Card difference −R1.00 | |
| 12.16 | Manager cash-up | Mandla does a cash-up himself | Sees expected and difference straight away | |
| 12.17 | Day's figures | Mandla → **Day's figures** for today | Takings, sales count, cash/card/EFT/credit, returns, adjustments, cash-up difference all match your notes | |
| 12.18 | Another day | Pick yesterday | Yesterday's figures, or "No till was opened this day" | |
| 12.19 | Account payment is cash | Open a shift with R0. Carol records a R50 payment on a customer's account. Cash up R50 | Manager sees expected cash **R50.00**, difference R0.00 | |
| 12.20 | Till not open | After cashing up, ring up bread and press **Cash** | Refused: the till is not open, with an **Open till** link. The bread stays on the sale | |
| 12.21 | Round-downs at cash-up | Round down 0.50 on a sale, then cash up | Who did what shows **Rounded down** 1 (R0.50) for that person | |

---

## 13. Audit log

After sections 4–12, Mandla → **Audit log**. Each of these is there, with the right person, and reads in words:

| ID | Entry | ✓ |
|---|---|---|
| 13.1 | Price change (old → new) | |
| 13.2 | Void (sale number, reason) | |
| 13.3 | Discount (amount, reason) | |
| 13.4 | Credit limit (old → new) | |
| 13.5 | Over the credit limit (sale, amount, limit) | |
| 13.6 | Backdated credit entry (date) | |
| 13.7 | Cash up (counted, expected, difference, card) with **Open cash-up** link | |
| 13.8 | Cash to the safe (amount, witness) | |
| 13.9 | Taken off the sale (item, qty, amount) | |
| 13.10 | Sale cleared (items, amount) | |
| 13.11 | People: added, role changed, PIN reset (no PIN shown), retired, restored | |
| 13.12 | Copied to USB (file name) | |
| 13.13 | Nothing on the log shows a PIN, a passphrase, or a whole customer record | |

---

## 14. Health light

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 14.1 | Fresh install | New test copy, sign in | **Red**. Checks page: no USB copy | |
| 14.2 | All green | Make a USB copy (§15) | **Green**, "All fine" | |
| 14.3 | Backup stopped | With the test till running, put the Windows clock **3 hours forward**, open the checks page | Red: backup more than 2 hours old. **Set the clock right**; green again | |
| 14.4 | Clock back | Windows clock back one day | Red: clock, with the time of the newest record. **Set it right again** | |
| 14.5 | Clock forward a little | Clock 5 minutes back | Still green | |
| 14.6 | USB old | Windows clock 8 days forward | Red: USB copy (and backup). Set it right | |
| 14.7 | Disk | (If a nearly full USB/test drive is available) run the test copy from it | Red: disk space | |
| 14.8 | Red keeps selling | While red, do a sale | Sale works normally | |
| 14.9 | Backup not sealed | Close the test till, remove the `BACKUP_PASSPHRASE` line from the test `.env`, start it again | Red: a backup is not encrypted, with how to fix it. Put the line back, restart: a `.db.enc` is made but it is **still red**. Move the plain `pos-….db` file out of `backups`; now it is green | |

---

## 15. Backups and restore

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 15.1 | Hourly | Keep the test till open 2 hours | A new `pos-….db.enc` in `backups` at start and each hour | |
| 15.1a | Hourly is sealed | Open the newest `pos-….db.enc` in Notepad | Gibberish; no customer names readable | |
| 15.2 | While selling | Sell during the minute a backup is taken | Sale works; backup restores (15.9) | |
| 15.3 | USB, short passphrase | Olivia → **USB backup**, passphrase `short` | Refused | |
| 15.4 | USB, mismatch | Two different passphrases | Refused, nothing written | |
| 15.5 | USB, no drive | Drive `Q:\` | "That drive cannot be found" | |
| 15.6 | USB copy | Real USB stick, passphrase of 12+ characters | Done. One `.db.enc` file in `spaza-backups` on the stick | |
| 15.7 | Unreadable without it | Open the `.db.enc` file in Notepad | Gibberish; no customer names readable | |
| 15.8 | Pulled out | Pull the stick out mid-copy (if you can catch it) | At most a `.part` file; no half `.db.enc` | |
| 15.9 | Restore hourly | Close the test till. `npm run restore-db backups\pos-<newest>.db.enc`, the test `BACKUP_PASSPHRASE` | Asks for the passphrase. "Integrity check … ok". A `before-restore-….db` is made | |
| 15.10 | Restore USB | `npm run restore-db E:\spaza-backups\pos-….db.enc`, right passphrase | Asks for passphrase, does **not** show it as typed. Restores. Data matches the time of the copy | |
| 15.11 | Wrong passphrase | Same with a wrong passphrase | "The passphrase is wrong or the file is damaged". Data **unchanged** | |
| 15.12 | Damaged file | Copy a backup, open it in Notepad, change a few characters, save; restore it | Refused before anything is replaced | |
| 15.13 | File not there | Restore a name that doesn't exist | Refused, shop untouched | |
| 15.14 | Undo a restore | Restore the `before-restore-….db` from 15.9 | Back to where you were | |
| 15.15 | Other PC | Monthly restore test from the [incident plan](procedures/incident-plan.md), on a laptop | Yesterday's sales and credit balances are there | |
| 15.16 | First-run setup | A second copy of the test folder with no `data` folder and no `BACKUP_PASSPHRASE` line in its `.env`. Start it and open it | Opens on **Set up the till**: owner's name, PIN twice, backup passphrase twice | |
| 15.17 | Setup refuses mistakes | Two different PINs; then `1234`; then two different passphrases; then an 8-character passphrase | Each refused, nobody made, nothing written to `.env` | |
| 15.16b | No backup before setup | With the setup page from 15.16 still open, look in the copy's `backups` folder | Empty, or not there yet. Nothing is backed up while nobody is set up | |
| 15.18 | Setup done | Name, a good PIN twice, a 12+ character passphrase twice | Sign-in screen. The owner signs in. `.env` now has a `BACKUP_PASSPHRASE` line. `backups` holds one `pos-….db.enc` and no plain `.db` file; the checks page shows **Backup — fine** | |
| 15.19 | Setup closed | Open `/setup` again | Goes to the sign-in screen. Nobody new can be made there | |
| 15.20 | Passphrase from the till | On the copy from 0.1, remove the `BACKUP_PASSPHRASE` line and restart. Olivia → **USB backup** → **Hourly backups**: a short one, then two that differ, then a good one | Short and different refused. Good: "Done. Every hourly backup from now on is locked…". No restart needed: the next hourly backup is a `.db.enc` | |
| 15.21 | Set only once | Open **USB backup** again; and as Mandla | Olivia sees "It cannot be changed here". Mandla cannot open the screen | |

---

## 16. Power and crashes (live PC, out of hours)

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 16.1 | UPS | Pull the UPS's wall plug for 30 seconds while selling | Till keeps running | |
| 16.2 | Hard off mid-sale | (Test copy on the live PC) bread on screen, hold the power button | After restart: no half sale. The sale either isn't there, or is there complete | |
| 16.3 | Off right after paying | Pay, then cut power within a second | After restart: the sale is there complete, with its payment, stock moved | |
| 16.4 | Ten times | Repeat 16.2 ten times | The database opens every time; no damage | |
| 16.5 | Error page | (Developer) force a database error | A plain error page, no code on screen. The sale on screen is not lost | |

---

## 17. Hardware (live PC)

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 17.1 | Scanner speed | Scan 20 items as fast as you can | Every one lands, none doubled | |
| 17.2 | Scanner Enter | Scan into the add box | Adds without pressing anything | |
| 17.3 | Damaged barcode | Scan a creased barcode | Either scans right or not at all; never the wrong product | |
| 17.4 | Printer | Print a receipt | Prints and cuts | |
| 17.5 | Printer off | Turn printer off, finish a sale | Sale still recorded; receipt can be reprinted later | |
| 17.6 | Paper out | Run the paper out | Same as 17.5 | |
| 17.7 | Cash drawer | Cash sale with receipt | Drawer opens. **The till does not send a drawer command itself:** it only opens if the printer driver is set to open the drawer when printing. Check the setting | |
| 17.8 | Touch | Every button on the till and More tapped with a finger | Each one hit first time, nothing too small | |
| 17.9 | Screen | Read the till from where the cashier stands, in daylight | Total and change readable | |

---

## 18. Security (live PC)

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 18.1 | BitLocker | Settings → Device encryption / BitLocker | On | |
| 18.2 | Recovery key | Find the BitLocker recovery key | It is at home, not in the shop | |
| 18.3 | Windows password | Sign out of Windows | Needs a password | |
| 18.4 | Not on the Wi-Fi | Repeat 1.5 | Till not reachable from a phone | |
| 18.5 | Guest Wi-Fi | Phone on the guest network | Cannot see the till PC | |
| 18.6 | Firewall | Windows Security → Firewall | On for all networks | |
| 18.7 | No secrets in the code | (Developer) `git log --all -- .env` and search the repository for PINs | Nothing | |
| 18.8 | Database file | Try to open `data\pos.db` in Notepad | No PINs readable (they are hashed) | |
| 18.9 | Remote Desktop | Settings → Remote Desktop | Off | |
| 18.10 | Shared PIN | Ask each staff member privately if they know anyone else's PIN | Nobody does. If someone does: change it (incident plan) | |

---

## 19. A real day, and the parallel run

| ID | Test | Steps | Expected | ✓ |
|---|---|---|---|---|
| 19.1 | Full day | Run a whole trading day on the till with the paper book alongside | — | |
| 19.2 | Cash matches | Cash-up difference | Within what the shop accepts, and explained | |
| 19.3 | Card matches | Card machine total vs till | Same | |
| 19.4 | Credit matches | Every credit customer touched today: till vs paper | Same | |
| 19.5 | Stock | Count 10 fast-moving items at close | Till matches the shelf, or the difference is explained | |
| 19.6 | Speed | Time 10 ordinary sales | Each under 30 seconds from first scan to change | |
| 19.7 | Staff | Each cashier sells alone for an hour using only the cheat sheet | No calls for help, or each call written down | |
| 19.8 | Two weeks | Repeat 19.1–19.5 every day | Till and paper book match **10 days in a row** before the book is retired | |

---

## 20. Known gaps, expected to fail today

These are not built yet, or are known problems. Test them so the list stays honest; tick when they are fixed.

| ID | What | Where it comes from | ✓ fixed |
|---|---|---|---|
| 20.1 | Sales above R5,000 used to need a tax invoice | Removed. The shop does not use it. Test 7.10 | ✓ |
| 20.2 | Receipts used to show tax wording | Removed. Test 7.10 | ✓ |
| 20.3 | Quick-add used to ask for a tax code | Removed. Test 4.13 | ✓ |
| 20.4 | Managers can change shelf prices on the product form, though the Prices screen is owner only | Test 3.9 | |
| 20.5 | Gujarati and Hindi (native & romanised scripts, per-user preference, setup, browser language) | Spec §11. Test 7.4 & 11.19 | ✓ |
| 20.6 | Manager PIN threshold (`adjustment_threshold_cents`) editable on Shop settings | Spec §8.9. Test 11.16 | ✓ |
| 20.7 | No encrypted cloud backup or phone dashboard yet | Spec Phase 6 | |
| 20.8 | Printer is not on the health light | Spec §8.14 | |
| 20.9 | Spec §4 and §8.1 still describe a 3% card surcharge, which migration 010 removed because surcharging is prohibited | **Fixed in spec 1.2** | ✓ |
| 20.10 | Tax on a discounted sale | Not used. The shop does not show tax | ✓ |
| 20.11 | Categories & markups editor, atomic Open packs, supplier purchases & margin alerts, weekly/monthly reports & price log | Spec Phases 1, 4 & 5. Tests 11.14–11.18 | ✓ |

---

## Failure log

| Date | Test ID | What I did | What happened | Who | Fixed (date) |
|---|---|---|---|---|---|
| | | | | | |
| | | | | | |
| | | | | | |

## Sign-off

| Section | Date | Initials |
|---|---|---|
| 0–3 | | |
| 4–8 | | |
| 9–11 | | |
| 12–13 | | |
| 14–15 | | |
| 16–18 | | |
| 19 | | |
