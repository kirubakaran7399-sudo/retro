# User-Point-of-View Logic, Error & UX Review — THE RETRO CAFETERIA POS

**Date:** 2026-12-14  
**Scope:** Full end-to-end review of `C:\retro\apps\pos\src\renderer\` and coupled IPC/backend boundaries (`posApi.ts`, `handlers.ts`, `orderService.ts`, `posQueryService.ts`, `inventoryService.ts`, `reportService.ts`, `windowsSpooler.ts`) from the perspective of a **Cashier**, **Owner**, and **Kitchen** workflow.

---

## Executive Summary

The counter POS compiles and passes existing unit tests, yet multiple workflow flaws break real restaurant operations:

| Severity | Count | Core User Impact |
|---|---:|---|
| **Critical / Data & Money Loss** | 9 | Settling open tables fails after a menu price edit; holding a bill can wipe the next customer's cart; cancelling the last KOT item traps a table permanently; changing Owner PIN locks the Owner out of Inventory/Reports/Backups; settings edits can wipe `relay_secret`; discounts over 100% corrupt report totals; invalid phone numbers silently skip WhatsApp receipts. |
| **Major / Keyboard, Modal & Backoffice Logic** | 15 | `Escape` and `Enter` shortcuts race or close modals mid-save; variant items show parent `Rs.0.00` prices; deactivated variants/add-ons disappear permanently; item edits reset out-of-stock status; duplicate renames throw raw SQLite errors; inventory rounding & report `topItems` disagree with totals; printing compiles C# via PowerShell on every slip inside a 5s timeout. |
| **UX & Layout Mistakes** | 9 | Narrow windows (`1024px`) overflow the cart; `PosBilling` omits Round-Off; quick-cash buttons hardcode `₹`; modals clip without scroll on `700px` screens; `OrdersHistory` hides customer phone/notes and allows duplicate refreshes; `SettingsAndMenuView` hides Zomato prices and off-screen errors. |

---

## Part 1: Critical User-POV Failures (Counter, Cash & Data Loss)

### 1. Holding a bill while the printer is slow erases the next customer's order
- **What happens to the user:** During a rush, the cashier clicks **Hold / Save KOT**, switches to **Takeaway (`F3`)**, and starts tapping items for the next walk-in customer while the thermal printer takes 2–5 seconds. When the previous KOT finishes printing, the app wipes the screen and deletes the new customer's cart.
- **Why:** In [PosBilling.tsx](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L459-L505), `handleHoldOpenOrder` disables only Hold and Checkout while `saveOpenOrder` awaits the print queue, leaving channel buttons, shortcuts, and menu cards active, then calls `clearOrderState()` unconditionally when the IPC call resolves.

### 2. Settling an open table fails if the Owner changed a menu price or availability
- **What happens to the user:** Table `T1` orders Coffee at `Rs.100`. Before `T1` pays, the Owner updates Coffee to `Rs.120` (or marks it out of stock) in **Settings & Menu**. When the cashier opens `T1` and clicks **Checkout**, the screen shows `Rs.100`, the customer pays `Rs.100`, and settlement crashes with `PAYMENT_AMOUNT_MISMATCH` or `MENU_ITEM_UNAVAILABLE`.
- **Why:** `handleSettleConfirm` ([PosBilling.tsx#L520](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L520)) always sends `items` even when no line changed, forcing [orderService.ts#L1096-L1150](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1096-L1150) to re-validate availability and overwrite stored prices.

### 3. Cancelling the last KOT item strands an empty table forever
- **What happens to the user:** Table `T1` has 1 item (`qty: 1`) sent to the kitchen. The guest cancels it via **Cancel KOT** (`newQty: 0`). The cart becomes empty (`[]`), `Clear Order` disappears, and `Hold` and `Checkout` are disabled. Table `T1` remains stuck in **Tables** as `Occupied (0 items • Rs.0.00)` with no way to free the table.
- **Why:** [orderService.ts#L939-L958](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L939-L958) deletes the last `order_items` row without closing or cleaning up the empty `OPEN` order, and [PosBilling.tsx#L812-L820](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L812-L820) keeps `activeOpenOrder` selected with an empty cart.

### 4. Unsaved `+` / `-` quantity changes on held items disappear on table Move or Merge
- **What happens to the user:** The cashier loads `T1` (1 × Tea), taps `+` to make it 2 × Tea without clicking Hold yet, then opens **Tables** and moves `T1` to `T2` (or merges into `T2`). Tea silently drops back to `1`.
- **Why:** `handleMoveOrMerge` ([PosBilling.tsx#L589-L597](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L589-L597)) only preserves brand-new lines (`!l.orderItemId`) and overwrites saved lines from the database.

### 5. Launch-Day Reset leaves deleted open orders stuck on the Billing screen
- **What happens to the user:** A table tab is loaded on the Billing screen. The Owner goes to **Settings & Menu** and clicks **Reset Test Orders for Launch Day**, then returns to Billing. The old deleted order is still on screen; trying to Hold or Settle it fails with `ORDER_NOT_FOUND`.
- **Why:** `PosBilling` stays mounted while hidden ([App.tsx#L280-L295](file:///C:/retro/apps/pos/src/renderer/App.tsx#L280-L295)) and never clears `activeOpenOrder` when `openOrders` updates ([PosBilling.tsx#L158](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L158)).

### 6. Changing the Owner PIN in Settings locks the Owner out of backoffice tabs
- **What happens to the user:** The Owner logs in with `1234`, opens **Settings & Menu**, changes the Owner PIN to `5678`, and then clicks **Backup Now**, **Inventory**, or **Reports**. Every screen fails with `INVALID_OWNER_PIN` and will not re-prompt for the PIN until the Owner clicks **Lock** and logs back in.
- **Why:** [SettingsAndMenuView.tsx#L1637-L1648](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1637-L1648) updates the database PIN without updating `ownerPin` state in [App.tsx#L57-L182](file:///C:/retro/apps/pos/src/renderer/App.tsx#L57-L182).

### 7. Saving Settings quickly (or after an error) can erase the WhatsApp Relay Secret
- **What happens to the user:** Opening **Settings & Menu** and clicking **Save Settings** before `getOwnerSettings` finishes loading (or if it failed) overwrites `relay_secret` in SQLite with `""`, silently breaking WhatsApp receipt authentication. Also, saving settings copies the unmasked `relay_secret` into `App.tsx` shared state ([App.tsx#L324](file:///C:/retro/apps/pos/src/renderer/App.tsx#L324)), where it stays in memory even for Cashiers.
- **Why:** [SettingsAndMenuView.tsx#L171-L193](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L171-L193) initializes the form with masked `relay_secret: ""` and later replaces the whole form asynchronously (`setForm`), also wiping any edits the Owner typed while waiting.

### 8. Discounts over 100% and negative split payments corrupt checkout math and reports
- **What happens to the user:**
  - Entering a Rs. 500 discount on a Rs. 100 order makes Grand Total `Rs.0.00`, yet saves `discount_paise = 50000` in SQLite, inflating discount metrics ([CheckoutModal.tsx#L79-L86](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L79-L86)).
  - Typing `-50` in **Cash Amount** under **Split** keeps `-50` displayed on screen while treating Cash as `0` and charging the entire bill to **UPI** ([CheckoutModal.tsx#L41-L45](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L41-L45), [CheckoutModal.tsx#L162-L174](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L162-L174)).

### 9. Invalid customer phone numbers silently skip WhatsApp, and previous names stick
- **What happens to the user:** If the cashier types a 9-digit phone number (or a typo starting with `0`/`1`) in Checkout, there is no warning; the order settles with no customer record and no WhatsApp PDF queued ([CheckoutModal.tsx#L277-L278](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L277-L278), [orderService.ts#L1174-L1198](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1174-L1198)). Also, if the cashier enters an existing customer's phone (auto-filling their name) and then corrects the phone to a new customer, the first customer's name remains in the box and gets saved onto the second customer ([CheckoutModal.tsx#L136-L160](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L136-L160)).

---

## Part 2: Major Keyboard, Modal, Backoffice & Printing Bugs

10. **Editing an out-of-stock item silently puts it back on sale:** [SettingsAndMenuView.tsx#L553](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L553) hardcodes `isAvailable: true` on update.
11. **Deactivated Variants and Add-ons vanish permanently from Settings:** [posQueryService.ts#L206-L215](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L206-L215) filters `is_active = 1`, so unchecking Active hides them forever with no way to restore them. If an unprinted cart line held that variant, clicking **Customize → Update Line** sets `variantId: null` and crashes settlement with `VARIANT_REQUIRED` ([VariantAddonModal.tsx#L63-L75](file:///C:/retro/apps/pos/src/renderer/components/VariantAddonModal.tsx#L63-L75)).
12. **Renaming items, variants, add-ons, or stock items to an existing name throws raw SQLite errors:** Edit paths skip duplicate-name checks ([posQueryService.ts#L326-L501](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L326-L501), [inventoryService.ts#L255-L279](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L255-L279)), and inventory edit allows case-duplicate names (`"milk"` vs `"Milk"`). Quick Add clashes on `short_code` when overwriting by `(category_id, name)`.
13. **Menu import leaves stale edit IDs active:** Importing a replacement JSON/CSV does not clear `editingMenuItemId` or `editingAddonId` ([SettingsAndMenuView.tsx#L698-L715](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L698-L715)).
14. **Keyboard `Escape` and double-submit races:**
    - `PosBilling`'s `Escape` listener unmounts `Cancel KOT` `OwnerPinModal` mid-request ([PosBilling.tsx#L307-L309](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L307-L309)) and races `CheckoutModal`'s `isSubmittingRef` ([PosBilling.tsx#L310-L314](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L310-L314)).
    - `OwnerPinModal` ([OwnerPinModal.tsx#L44-L64](file:///C:/retro/apps/pos/src/renderer/components/OwnerPinModal.tsx#L44-L64)) and `OrdersHistory` (`handleVoidSubmit`, `runPrintJob`) lack synchronous `useRef` submit locks; double-clicking **Issue Credit Note** sends two voids. `runPrintJob` overwrites a single `printingKey`, unlocking Order A's button if Order B is clicked ([OrdersHistory.tsx#L23-L164](file:///C:/retro/apps/pos/src/renderer/components/OrdersHistory.tsx#L23-L164)).
    - `PinLock` ([PinLock.tsx#L58](file:///C:/retro/apps/pos/src/renderer/components/PinLock.tsx#L58)) and `PosBilling` ([PosBilling.tsx#L359](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L359)) `keydown` effects omit dependency arrays, re-binding listeners on every keystroke. `PinLock` also hardcodes default PINs (`1234 • 0000`) on the screen ([PinLock.tsx#L143](file:///C:/retro/apps/pos/src/renderer/components/PinLock.tsx#L143)).
    - Search `Enter` picks `filteredItems[0]` even if unavailable instead of skipping to the first sellable or exact `short_code` match ([PosBilling.tsx#L687-L693](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L687-L693)).
    - Split Line modal input does not submit on `Enter` ([PosBilling.tsx#L1160-L1168](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L1160-L1168)); Inventory, Void, and Variant Manager modals ignore `Escape`.
15. **Variant item cards display wrong `"From"` price:** Shows the parent `menu_items` price (`Rs.0.00` when prices live on variants) instead of the minimum active variant price ([PosBilling.tsx#L742-L743](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L742-L743)).
16. **Clearing `backup_dir` in Settings still backs up to the old folder:** [handlers.ts#L389](file:///C:/retro/apps/pos/src/main/ipc/handlers.ts#L389) falls back to saved DB `settings.backup_dir` when the input is cleared. Also, blanking `business_day_cutoff_hour` saves `""` which `Number("")` turns into `0` (`00:00 AM`) ([posQueryService.ts#L134-L139](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L134-L139)).
17. **Inventory & Reports precision and filter gaps:**
    - Inventory accepts `0.0000001` qty, rounds to `0`, and logs empty movements ([InventoryView.tsx#L120-L134](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L120-L134)); per-row Stock Worth rounds per row while total Stock Worth rounds once at the sum ([InventoryView.tsx#L304](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L304)).
    - Reports allow impossible calendar dates like `2026-02-31` ([ReportsView.tsx#L13-L18](file:///C:/retro/apps/pos/src/renderer/components/ReportsView.tsx#L13-L18)), keep **Export CSV** enabled after load errors ([ReportsView.tsx#L172-L179](file:///C:/retro/apps/pos/src/renderer/components/ReportsView.tsx#L172-L179)), and `topItems` excludes voided orders even though Gross Sales/Tenders include them ([reportService.ts#L181](file:///C:/retro/apps/pos/src/main/services/reportService.ts#L181)). `exportReportCsv` hardcodes `'Rs.'`, mislabels `directOrderCount`, and merges Direct + Aggregator credit notes ([reportService.ts#L256-L316](file:///C:/retro/apps/pos/src/main/services/reportService.ts#L256-L316)).
18. **Windows printing compiles C# on every slip inside a 5s timeout:** [windowsSpooler.ts#L120-L122](file:///C:/retro/apps/pos/src/main/printing/windowsSpooler.ts#L120-L122) passes a multi-line C# here-string to `powershell.exe -Command` and runs `Add-Type` on every print job, risking quoting failures and `5000ms` timeouts on cold runs.

---

## Part 3: User-Visible UI, Layout & UX Mistakes

19. **Narrow windows (`1024px`, the app's `minWidth`) overflow the billing layout:** On `< lg` widths, `cart-panel` (`shrink-0`, no max-height) pushes the menu grid off-screen ([PosBilling.tsx#L625](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L625), [PosBilling.tsx#L795](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L795)).
20. **Cart totals omit the Round-Off line:** [PosBilling.tsx#L984-L1015](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L984-L1015) hides `Round-off`, so Subtotal + GST looks off by up to `Rs.0.50` compared to Grand Total until opening Checkout.
21. **Quick-cash buttons hardcode `₹` instead of `currencySymbol` (`Rs.`):** [CheckoutModal.tsx#L597](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L597).
22. **Tables badge & modal mismatch:** In Dine-In, `Tables (T1–T12)` badge counts Takeaway held orders too ([PosBilling.tsx#L667-L671](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L667-L671)); in Takeaway, `Held Orders (0)` opens a modal labeled `Dine-In Tables (T1–T12)` with no Takeaway section ([TableGridModal.tsx#L239-L262](file:///C:/retro/apps/pos/src/renderer/components/TableGridModal.tsx#L239-L262)); `Move` and `Close` stay clickable while `busy`.
23. **Unscrollable modals at `700px–768px` height:** Variant Manager ([SettingsAndMenuView.tsx#L1696](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1696)) and Inventory modals ([InventoryView.tsx#L380-L641](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L380-L641)) lack `max-h-[90vh] overflow-y-auto`.
24. **Settings & Menu UX gaps:** Table header says `Swiggy/Zomato` but hides Zomato prices ([SettingsAndMenuView.tsx#L1378](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1378)); `errorBanner` renders only at the top of the page (invisible when scrolled down); toggling item availability gives no status toast.
25. **Orders History UX gaps:** Search box promises customer phone search, yet the table never renders customer name/phone or add-ons/notes ([OrdersHistory.tsx#L226-L269](file:///C:/retro/apps/pos/src/renderer/components/OrdersHistory.tsx#L226-L269)); `limit: 100` truncates silently; clicking Refresh within 200ms of typing fires a duplicate fetch; SQL `LIKE` fails to escape `%` / `_` ([posQueryService.ts#L594-L600](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L594-L600)).
26. **CheckoutModal `isOpen` reuse risk & `InventoryView` unmount race:** `CheckoutModal` only resets `cashEditedRef` on `isOpen` change ([CheckoutModal.tsx#L70-L127](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L70-L127)); `InventoryView.loadSummary` lacks a `requestIdRef` guard ([InventoryView.tsx#L65-L77](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L65-L77)).

---

## Part 4: Brainstorming — Approaches to Fix & Upgrade (Pending Your Approval)

Per `GEMINI.md` (`superpowers`, `ponytail`) and the project's installed skills (`redesign-existing-projects`, `design-taste-frontend`, `frontend-design`, `nodejs-backend-patterns`):

### Option A: Targeted Bug-Fix & Ergonomics Pass (Recommended for Speed & Stability)
- **How it works:** Fix all 26 logical, state, security, printing, and layout bugs across the existing Tailwind dark-slate UI (`PosBilling`, `CheckoutModal`, `TableGridModal`, `VariantAddonModal`, `OwnerPinModal`, `PinLock`, `OrdersHistory`, `InventoryView`, `ReportsView`, `SettingsAndMenuView`, plus `orderService`, `posQueryService`, `inventoryService`, `reportService`, `windowsSpooler`, `handlers`).
- **Skills applied:** `ponytail` (smallest complete fix, no speculative abstractions), `nodejs-backend-patterns` (strict IPC/service validation and pre-compiled Windows spooler), `redesign-existing-projects` (scroll-safe modals, tabular numbers, clear inline validation & empty/error states, proper `Escape`/`Enter`/focus traps).
- **Trade-off:** Preserves the exact current visual aesthetic and layout structure while making every user flow reliable and bug-free.

### Option B: Bug-Fix Pass + Full Visual & Component Redesign (`design-taste-frontend` + `redesign-existing-projects`)
- **How it works:** Apply all logic/backend fixes from Option A **plus** redesign the visual layer (typography, spacing, color surfaces, contrast, card hierarchy, keyboard hint badges, responsive layout at `1024×700` and `1440×900`, micro-interactions).
- **Skills applied:** `design-taste-frontend`, `redesign-existing-projects`, `frontend-design`, `nodejs-backend-patterns`.
- **Trade-off:** Higher UI churn and test selector updates; takes longer to review and verify visually.

### Option C: Critical Counter & Data-Loss Fixes Only
- **How it works:** Fix only Part 1 (items #1–#9) plus Windows spooler reliability (#18), leaving backoffice/reporting/layout issues for later.
- **Trade-off:** Fast patch, but leaves known keyboard races, menu/variant traps, and reporting/layout defects unresolved.
