# Frontend Logic & Bug Audit Report — THE RETRO CAFETERIA POS

**Date:** 2026-12-14
**Scope:** All frontend components under `apps/pos/src/renderer/` cross-checked against `apps/pos/src/shared/posApi.ts`, `apps/pos/src/main/ipc/handlers.ts`, `apps/pos/src/main/services/*`, `apps/pos/src/main/db/schema.sql`, and `packages/shared/src/gst.ts`.
**Note on `/egm-review`:** The `egm-review` protocol is built to audit design documents (`TargetFile`), not TypeScript/React source code. To directly answer your request for a frontend bug review, two independent read-only code reviewers audited every frontend file and consolidated the verified findings below.

---

## Summary Counts

| Severity | Count | Key Risk Areas |
|---|---|---|
| **Blocker** | **2** | Cashier retains Owner privileges across session; Inventory `ADJUSTMENT` action missing from UI |
| **Major** | **16** | Modal focus stealing `Enter` into cart; Held Takeaway orders unreachable; cart loss on tab switch / KOT cancel / table switch; Void modal leaks Owner PIN; missing `AUTO_SALE` item linking & variant/addon CRUD; Reports cutoff mismatch & Gross-vs-Net card mismatch; Settings fields missing & negative retention bug |
| **Minor** | **11** | `Split Line` Cancel leaves duplicate item; stale cash tendered; missing `Esc` on `OwnerPinModal`; false-positive reprint toast; search race; hardcoded `(Rs.)` labels; Tailwind overflow |

---

## Blockers (Fix Immediately)

### B1. Owner-session privilege leak across Cashier shifts
- **Files:** `apps/pos/src/renderer/App.tsx:57`, `App.tsx:157-164`, `App.tsx:332-348`; `apps/pos/src/main/ipc/handlers.ts`
- **Problem:** When logged in as `CASHIER`, entering the Owner PIN once to open `Inventory`, `Reports`, or `Settings & Menu` sets `ownerUnlocked = true`, which is never cleared when switching back to `Billing` or `Orders` (only on full `Lock`). If an Owner unlocks a tab and walks away, the Cashier keeps full Owner tab access for the rest of the shift. Backend read/export handlers (`reports:getDaily`, `reports:getMonthly`, `reports:exportCsv`, `inventory:getSummary`, `settings:get`, `staff:list`) also do not verify Owner authorization.
- **Fix:** Require Owner PIN re-entry whenever a `CASHIER` session enters an owner-only tab (clear `ownerUnlocked` on leaving owner tabs), and enforce Owner role/PIN checks on sensitive read/export IPCs.

### B2. `ADJUSTMENT` stock movement is unreachable in the Inventory UI
- **Files:** `apps/pos/src/renderer/components/InventoryView.tsx:23-26`, `InventoryView.tsx:225-261`, `InventoryView.tsx:438-442`; `apps/pos/src/main/services/inventoryService.ts:144-149`
- **Problem:** The Edit modal instructs staff to *"Use Purchase / Wastage / Adjustment to change stock qty"*, and `movementTarget` supports `'ADJUSTMENT'`, yet the table Actions column only renders `Purchase`, `Wastage`, and `Edit`. Staff cannot record stock count corrections from the UI.
- **Fix:** Add an `Adjustment` button to each inventory row and support signed non-zero quantity inputs in the movement modal.

---

## Majors (Logical Errors & Broken Workflows)

### M1. Focus stays on `searchInputRef` behind modals — `Enter` adds items behind Checkout/Variant dialogs
- **Files:** `PosBilling.tsx:269-274, 560-571`, `CheckoutModal.tsx:265-293`, `VariantAddonModal.tsx:120-125`, `TableGridModal.tsx:79-84`
- **Problem:** Pressing `F1` (focus search) → `Enter` → `F9` (open Checkout) → `Enter` (to settle) leaves browser focus on `searchInputRef` behind the modal. `CheckoutModal`'s `onKeyDown` never fires; instead `searchInputRef` fires and adds another item to the cart behind the open checkout modal while `cashTenderedRupees` stays at the old total.
- **Fix:** Guard `searchInputRef` `onKeyDown` with `if (anyModalOpen) return`, blur `searchInputRef` when opening any modal, and focus the opened modal (`tabIndex={-1}` + `.focus()` or `autoFocus` on primary input/dialog).

### M2. Held Takeaway orders are inaccessible from `TAKEAWAY` mode
- **Files:** `PosBilling.tsx:418-423, 542-556`, `TableGridModal.tsx:231-253`
- **Problem:** Holding a Takeaway order leaves `channel === 'TAKEAWAY'` and clears the cart, but the button that opens `TableGridModal` (the only place rendering Held Takeaway Orders) is hidden unless `channel === 'DINE_IN'`.
- **Fix:** Show a `Held Orders` button in `TAKEAWAY` mode (or always show `Tables & Held` with counts).

### M3. `cancelKotItem` and `moveOrMergeTable` wipe unsaved cart items
- **Files:** `PosBilling.tsx:1094-1118`, `PosBilling.tsx:483-487`
- **Problem:** Cancelling one KOT-printed item calls `setCart(hydrateCartFromOrder(res.order))`, replacing the entire React cart with DB rows and silently deleting any newly added unsaved items or edits. Merging into the active open order does the same.
- **Fix:** Update only the affected `orderItemId` line on `cancelKotItem` (preserving unsaved `!l.orderItemId` lines) and warn/confirm before merging into an active unsaved cart.

### M4. Switching tabs unmounts `PosBilling` and destroys the unsaved cart
- **Files:** `App.tsx:240-258`
- **Problem:** `{activeTab === 'billing' && <PosBilling ... />}` unmounts `PosBilling` whenever a Cashier checks `Orders` (e.g., to reprint a receipt), discarding `cart`, `selectedTable`, `activeOpenOrder`, `riderCode`, and packaging charges without warning.
- **Fix:** Keep `PosBilling` mounted (`className={activeTab === 'billing' ? ... : 'hidden'}`) and pass `isActiveTab={activeTab === 'billing'}` to gate keyboard shortcuts.

### M5. `CheckoutModal` can close mid-settlement, and `Hold / Save KOT` races with `F9`
- **Files:** `PosBilling.tsx:230-232, 269-274, 417-423, 454-456, 900`, `CheckoutModal.tsx:295-302, 647-654`, `PinLock.tsx:15-17`
- **Problem:**
  1. Pressing `Esc` or clicking the `X` close button dismisses `CheckoutModal` even while `submitting` is `true`.
  2. Pressing `F9` / clicking `Checkout` is not blocked while `Hold / Save KOT` (`holdingOrder`) is in flight.
  3. `clearOrderState()` runs *after* `await onRefreshOpenOrders()`; if refreshing open orders fails after `settleOrder`/`saveOpenOrder` already committed, the settled cart stays on screen.
- **Fix:** Block `Esc`/`X` while `submitting`; disable `F9`/Checkout while `holdingOrder`; run `clearOrderState()` immediately when `saveOpenOrder`/`settleOrder` resolves; add `useRef` submit locks in `handleHoldOpenOrder` and `PinLock.submitPin`.

### M6. Editing Kitchen Notes on a KOT-printed item never prints a KOT
- **Files:** `VariantAddonModal.tsx:46, 213-246`, `PosBilling.tsx:950-956`, `orderService.ts:423-432, 464`
- **Problem:** `VariantAddonModal` keeps Kitchen Notes editable when `kotPrintedQty > 0`. Saving updates `order_items.notes` in SQLite, but `emitPendingKotForOrder` only prints when `qty - kot_printed_qty > 0`, so the kitchen never sees the note change.
- **Fix:** Lock Kitchen Notes in `VariantAddonModal` when `isKotLocked` (`kotPrintedQty > 0`) and prompt staff to use `Split Line` for new units with different notes.

### M7. `selectedTable` collision on `moveOrMergeTable` & silent cart wipe on table/channel switch
- **Files:** `PosBilling.tsx:185-189, 460-476, 483-487`
- **Problem:** Moving `T1` onto free `T2` while the cashier has unsaved cart items on `selectedTable = 'T2'` (`activeOpenOrder === null`) leaves `T2` selected with the old unsaved cart; saving then throws `TABLE_ALREADY_OCCUPIED: T2`. Switching channels or clicking an occupied table also overwrites unsaved cart items without confirmation.
- **Fix:** Clear `selectedTable` if `!activeOpenOrder && selectedTable === targetTable` after move/merge, and prompt confirmation before discarding non-empty unsaved carts on table/channel switch.

### M8. Void modal leaks `voidReason` and `voidOwnerPin` across orders
- **Files:** `OrdersHistory.tsx:22-27, 234-238, 323`
- **Problem:** Opening or cancelling the Void modal does not clear `voidReason` or `voidOwnerPin`, leaving the Owner PIN pre-filled for the next order voided in the session.
- **Fix:** Reset `voidReason`, `voidOwnerPin`, `voidError`, and `restoreStock` in `openVoidModal` and `closeVoidModal`.

### M9. `Reprint KOT` only reprints the last KOT
- **Files:** `OrdersHistory.tsx:220-229`; `orderService.ts:462-507`
- **Problem:** `OrdersHistory` hardcodes `order.kots[order.kots.length - 1].id`. On multi-round table orders or orders followed by a `CANCEL` KOT, earlier KOT slips cannot be reprinted.
- **Fix:** Render a per-KOT selector or buttons (`KOT #1`, `KOT #2`, `CANCEL #3`) when `order.kots.length > 1`.

### M10. `OrdersHistory` lacks a `businessDate` filter and caps at 100 recent orders
- **Files:** `OrdersHistory.tsx:29-43, 114-134`; `posQueryService.ts:409-442`
- **Problem:** Backend `listRecentOrders` accepts `businessDate`, but the UI never exposes a date picker and hardcodes `limit: 100`.
- **Fix:** Add a `businessDate` filter input (plus Clear button) wired to `listRecentOrders`.

### M11. `AUTO_SALE` inventory items cannot be linked to any menu item, variant, or add-on
- **Files:** `InventoryView.tsx:394-403`, `SettingsAndMenuView.tsx`, `posApi.ts:140-151`
- **Problem:** Staff can create `AUTO_SALE` stock items, but no UI or IPC DTO exposes `stockItemId` on menu items, variants, or add-ons, so `AUTO_SALE` never triggers during billing.
- **Fix:** Add `stockItemId` selection to Menu Item / Variant / Add-on editing in `SettingsAndMenuView` and `posQueryService.ts`.

### M12. Editing `Unit` on an existing inventory item does not convert qty, cost, or threshold
- **Files:** `InventoryView.tsx:381-391`, `inventoryService.ts:191-225`
- **Problem:** Changing `5 kg` at `Rs. 480` to `g` leaves `current_qty = 5` and `unit_cost_paise = 48000` (`5 g` at `Rs. 480/g`).
- **Fix:** Disable `Unit` edits when editing an existing item (or scale values across `kg <-> g` and `L <-> ml`).

### M13. Duplicate-name inventory create overwrites existing item and drops `Current Qty`
- **Files:** `InventoryView.tsx:115-135`, `inventoryService.ts:273-285`
- **Problem:** Creating a new inventory item with an existing name updates the existing row (ignoring `currentQty`) and shows `"Added <name>"`.
- **Fix:** Reject duplicate names in create mode with a clear error message.

### M14. Inventory modals lack client validation and double-submit locking
- **Files:** `InventoryView.tsx:86-135, 344-349, 466-471`
- **Problem:** Double-clicking `Save Movement` records `PURCHASE` or `WASTAGE` twice; empty/negative/invalid numbers hit raw backend errors.
- **Fix:** Add `submitting` state to disable submit buttons during IPC and validate quantities, costs, name, and PIN before submit.

### M15. `ReportsView` cutoff mismatch, Gross-vs-Net card mismatch, and empty-date / CSV cancel bugs
- **Files:** `ReportsView.tsx:11-57, 91-116, 131-181`, `packages/shared/src/gst.ts:48-59`
- **Problem:**
  1. Initial date/month uses `new Date()` instead of `computeBusinessDate(new Date(), settings.business_day_cutoff_hour)`, showing an empty day between `00:00` and `03:59`.
  2. Card 2 shows `netPayableGstPaise` alongside `CGST {directCgstPaise} + SGST {directSgstPaise}` (which includes voided orders), and Cards 1 & 3 show gross totals without labeling Gross vs. Net after Credit Notes.
  3. Clearing the date/month input triggers `INVALID_BUSINESS_DATE` while leaving stale report numbers rendered; cancelling CSV save still shows a green toast `'CSV export cancelled or prepared'`.
- **Fix:** Use `computeBusinessDate`, reconcile Gross vs. Net labels across all 4 cards, guard empty dates + clear stale report on error, disable `Export CSV` while exporting, and omit success toast when `savedPath` is absent.

### M16. `SettingsAndMenuView` missing fields, unvalidated retention, menu truncation/CRUD gaps, and importer edge cases
- **Files:** `SettingsAndMenuView.tsx:29-51, 72-100, 146-217, 240-412, 433-623`
- **Problem:**
  1. Missing UI inputs for `business_day_cutoff_hour`, `invoice_prefix`, `credit_note_prefix`, `aggregator_prefix`, `sac_code`, `relay_url`, `relay_secret`, and `whatsapp_template_name`.
  2. Negative `backup_retention_days` (e.g. `-5`) is truthy in `Number(...) || 30` and causes `runBackupNow` to delete all backups except 1; empty `restaurant_name`/`printer_name` are not blocked; `Test Print` and `Backup Now` lack in-flight locks.
  3. Menu table truncates silently at `catalog.items.slice(0, 120)` with no search/pagination, no Edit item, and no Variant/Add-on CRUD. Quick Add accepts negative/`NaN` prices, duplicate `short_code`s, and fails with FK error when categories are empty.
  4. `if (!picked?.contentText) return;` treats empty files as Cancel; `parsedJson ? ... : ...` misroutes falsy JSON (`null`/`false`/`0`/`""`) to CSV; modal does not warn that JSON import replaces/deactivates omitted menu entries.
- **Fix:** Expose all settings fields with validation (`backup_retention_days >= 1`, `cutoff_hour 0..23`, non-empty names), add in-flight button locks, add search/pagination + Edit/Variant/Addon CRUD in Menu tab, validate Quick Add prices (`>= 0`, non-empty category), and fix importer empty-file/`isJson` checks + replacement warning.

---

## Minors (Polish & Edge Cases)

1. **`Split Line` Cancel / `Esc` leaves duplicate line in cart** (`PosBilling.tsx:233-235, 342-360, 1039-1045`).
2. **`Discount` row missing from `PosBilling` totals UI; `riderCode` & `aggregatorPackagingRupees` leak across channel switches** (`PosBilling.tsx:168, 175, 181-210, 858-883`).
3. **`OwnerPinModal` lacks `Escape` key handler** (`OwnerPinModal.tsx:50-138`).
4. **`CheckoutModal` `cashTenderedRupees` stays stale if discount/packaging changes before manual edit** (`CheckoutModal.tsx:85-87`).
5. **Menu items with `has_variants = true` and zero active variants add `variantId: null` and fail with `VARIANT_REQUIRED`** (`PosBilling.tsx:323-324`).
6. **Repeated identical `statusMessage` strings fail to reset the 4s auto-dismiss timer; session bootstrap `Promise.all` lacks `.catch()`** (`App.tsx:88-101`).
7. **`OrdersHistory`: Reprint shows green success toast even when printer fails/times out, lacks button lock, allows reprinting `VOIDED` bills as unmarked Tax Invoices, shows misleading GST text on Sec 9(5) void, and has an un-debounced search race** (`OrdersHistory.tsx:29-69, 211-230, 271`).
8. **`InventoryView`: Hardcoded `(Rs.)` labels ignore `currencySymbol`, and empty inventory table has no empty-state row** (`InventoryView.tsx:266, 298, 418`).
9. **`SettingsAndMenuView`: Staff PIN dropdown includes inactive staff (`posQueryService.ts:143-150`) and stays enabled if `staffList` is empty** (`SettingsAndMenuView.tsx:67, 102-114, 629-669`).
10. **Tailwind v4 layout: `flex-1` inputs missing `min-w-0`, and `OrdersHistory`/`InventoryView` tables use `overflow-y-auto` instead of `overflow-auto`** (`SettingsAndMenuView.tsx:366, 386, 438, 641`, `OrdersHistory.tsx:146`, `InventoryView.tsx:179`).
11. **Non-`Billing` shortcuts:** When keeping `PosBilling` mounted (`M4`), ensure `F1`–`F5`/`F9`/`Esc` shortcuts check `isActiveTab`.
