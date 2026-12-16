# EGM Bug & Logic-Mistake Backlog — THE RETRO CAFETERIA POS (`v0.1.4+`)

**Date:** 2026-12-16  
**Audit Scope (Read-Only):**
- `C:\retro\apps\pos\src\main\services\`
- `C:\retro\apps\pos\src\main\ipc\`
- `C:\retro\apps\pos\src\main\printing\`
- `C:\retro\apps\pos\src\renderer\components\`
- (Plus `C:\retro\apps\pos\src\renderer\utils\posUi.tsx` for error-message mapping)

**Purpose:** Plain-English, prioritized backlog of verified bugs, security/integrity gaps, and logic mistakes discovered in the current `v0.1.3` codebase, ready to guide `v0.1.4+` bugfix sprints immediately after `v0.1.3` ships.

---

## Summary

| Severity | Count | Focus |
| :--- | :---: | :--- |
| **Blocker** | 3 | Owner PIN rate-limit rollback bypass; Sold-out/inactive items breaking open tables; Quick-Add silent overwrites & case-duplicate catalog rows |
| **Major** | 7 | Variant deactivation stranding items; UTC timestamps on 80mm receipts; cold-start C# spooler timeout & unversioned temp DLL; Voided items in Top Items & CSV summary mismatch; negative inventory stock; unvalidated BMP logo + form reset before catalog refresh; cached plaintext Owner PIN & modal close race |
| **Minor** | 8 | Error-code mapping mismatches; 500-order history cap & missing tendered/change display; inventory worth rounding drift; inline adjust keyboard gaps; Settings variant price display & inactive add-ons; validation tab focus & photo size limit mismatch; void stock restore on inactive items & aggregator CN zero-GST lines; Checkout name stickiness & updater version fallback |

---

## Blockers (Fix First in `v0.1.4`)

### B1. Owner PIN lockout can be bypassed by retrying inside transactional endpoints
- **Plain-English Impact:** After 8 wrong PINs, the POS is supposed to lock PIN checks for 30 seconds. However, all Owner-gated mutations check the Owner PIN *inside* a SQLite transaction and immediately throw `INVALID_OWNER_PIN` when it fails. Throwing rolls back the database transaction, erasing the failed-attempt counter update — allowing unlimited brute-force attempts against the Owner PIN.
- **Exact Citations:**
  - Lockout counter writes: [authService.ts:46-52](file:///C:/retro/apps/pos/src/main/services/authService.ts#L46-L52), [authService.ts:117](file:///C:/retro/apps/pos/src/main/services/authService.ts#L117)
  - Rolled-back callers: [authService.ts:130-134](file:///C:/retro/apps/pos/src/main/services/authService.ts#L130-L134) (`updateStaffPin`), [inventoryService.ts:59-64](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L59-L64), [inventoryService.ts:106-108](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L106-L108), [inventoryService.ts:245-246](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L245-L246), [posQueryService.ts:88-93](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L88-L93), [posQueryService.ts:133-134](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L133-L134), [posQueryService.ts:275-276](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L275-L276), [posQueryService.ts:332-333](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L332-L333), [posQueryService.ts:483-484](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L483-L484), [posQueryService.ts:558-559](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L558-L559), [orderService.ts:597-601](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L597-L601), [orderService.ts:936-940](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L936-L940), [orderService.ts:1359-1363](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1359-L1363), [orderService.ts:1464-1468](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1464-L1468)
- **Fix Direction:** Verify `ownerPin` (and persist failure counters) *before* entering `db.transaction()` (or record failures via a separate non-rolled-back step).

### B2. Marking an item "Sold Out" or deactivating a variant blocks open tables that already ordered it
- **Plain-English Impact:** Suppose Table `T1` orders the last slice of Brownie (KOT printed and served). The cashier marks Brownie **Sold Out** so no new tables order it. Later, `T1` orders a Coffee and clicks **Hold** or **Checkout**. Because the cart has edits, the UI sends all lines—including the already-served Brownie—and the backend rejects the entire order with `MENU_ITEM_UNAVAILABLE` (or `VARIANT_UNAVAILABLE`). The cashier cannot add items or settle `T1` without temporarily putting Brownie back in stock.
- **Exact Citations:**
  - Backend availability checks on all incoming lines: [orderService.ts:231-233](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L231-L233), [orderService.ts:248-250](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L248-L250), [orderService.ts:365](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L365)
  - Full-cart resend on Hold or edited Checkout: [PosBilling.tsx:621](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L621), [PosBilling.tsx:699](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L699)
- **Fix Direction:** In `syncOrderItems` / `resolveOrderLine`, allow existing `orderItemId` lines (`kot_printed_qty > 0` or unchanged quantity) to retain their already-ordered item/variant even if it was later marked Sold Out or deactivated, while still blocking increases or newly added unavailable items.

### B3. Quick Add Menu Item silently overwrites existing items, and Category/Variant/Add-on inserts create case-duplicates
- **Plain-English Impact:** In **Settings & Menu**, if the Owner uses the **Quick Add Menu Item** form (without clicking Edit) and types the name of an existing item in the same category, it silently overwrites that item's prices, short code, stock link, veg flag, and wipes its linked add-ons instead of warning that the item already exists. Similarly, Quick Add for Categories, Variants, and Add-ons uses case-sensitive SQLite `ON CONFLICT`, so exact-case matches silently overwrite existing records while `"large"` vs `"Large"` creates duplicate entries.
- **Exact Citations:**
  - Silent menu item overwrite & add-on wipe: [posQueryService.ts:356-440](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L356-L440), [posQueryService.ts:468-474](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L468-L474)
  - Case-sensitive `ON CONFLICT` upserts: [posQueryService.ts:297-306](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L297-L306) (`upsertCategory`), [posQueryService.ts:521-536](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L521-L536) (`upsertMenuItemVariant`), [posQueryService.ts:590-601](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L590-L601) (`upsertAddon`)
- **Fix Direction:** When `id === undefined`, check `LOWER(TRIM(name))` and reject with a clear `*_ALREADY_EXISTS` error (just as the edit branches already do).

---

## Major (Operational, Financial, or Printing Flaws)

### M1. Deactivating all variants of an item permanently strands it as `UNAVAILABLE`
- **Plain-English Impact:** Adding/activating a variant flips `menu_items.has_variants = 1`. If the Owner later unchecks **Variant Active** on the last active variant, `has_variants` remains `1`. The item shows as permanently `UNAVAILABLE` on the billing grid and rejects orders with `VARIANT_REQUIRED`, even though base prices still exist on the item.
- **Exact Citations:** [posQueryService.ts:539-546](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L539-L546), [MenuCatalogPane.tsx:54-56](file:///C:/retro/apps/pos/src/renderer/components/MenuCatalogPane.tsx#L54-L56), [orderService.ts:255-257](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L255-L257)
- **Fix Direction:** Update `has_variants = activeCount > 0 ? 1 : 0` (or block deactivating the last variant if the parent has `0` base price).

### M2. Thermal 80mm bills, KOTs, Credit Notes, and Z-Reports print raw UTC timestamps and omit Cash tendered/change
- **Plain-English Impact:** Every printed thermal receipt shows raw ISO UTC time (e.g., `2026-12-16T08:10:54.123Z` — 5h 30m behind IST) instead of readable local café date/time, confusing customers and kitchen staff. Additionally, cash bills print `Paid (CASH) Rs.240.00` without showing how much cash the customer handed over or the change returned (unlike the WhatsApp PDF receipt, which does format local time and tendered cash).
- **Exact Citations:**
  - Raw UTC ISO strings on thermal slips: [escposFormatter.ts:537](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L537) (bill), [escposFormatter.ts:632](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L632) (KOT), [escposFormatter.ts:680](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L680) (credit note), [escposFormatter.ts:712](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L712) (Z-Report)
  - Missing cash tendered/change lines: [escposFormatter.ts:564-569](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L564-L569) (compare [pdfBuilder.ts:16-27](file:///C:/retro/apps/pos/src/main/services/pdfBuilder.ts#L16-L27), [pdfBuilder.ts:271-277](file:///C:/retro/apps/pos/src/main/services/pdfBuilder.ts#L271-L277))

### M3. First thermal print compiles C# inside the 5-second timeout and caches an unversioned DLL in `%TEMP%`
- **Plain-English Impact:** On a fresh Windows machine or after `%TEMP%` cleanup, the very first print job invokes `powershell.exe` + `Add-Type` C# compilation inside `PrintQueue`'s `5000ms` timeout, which can time out the first bill/KOT on slower machines or under Windows Defender scanning. Also, `RetroRawPrinter.dll` in `os.tmpdir()` has no version/hash suffix, so future C# spooler updates would keep loading the stale cached DLL.
- **Exact Citations:** [windowsSpooler.ts:22](file:///C:/retro/apps/pos/src/main/printing/windowsSpooler.ts#L22), [windowsSpooler.ts:34-136](file:///C:/retro/apps/pos/src/main/printing/windowsSpooler.ts#L34-L136), [windowsSpooler.ts:470](file:///C:/retro/apps/pos/src/main/printing/windowsSpooler.ts#L470)

### M4. "Top Selling Items" includes voided mistake bills, and CSV Summary omits Net Direct Sales
- **Plain-English Impact:** If a cashier accidentally rings up 20 burgers on a wrong bill and voids it with a Credit Note, net sales and net GST subtract the void, **but `Top Selling Items` still counts all 20 voided burgers** across the Reports screen, Z-Report printout, and CSV export. In addition, the exported CSV Summary section displays gross `Direct Total` alongside `Net Payable GST` with no `Net Direct Sales` line, making spreadsheet totals misleading.
- **Exact Citations:**
  - Voided orders included in `topItems`: [reportService.ts:185-202](file:///C:/retro/apps/pos/src/main/services/reportService.ts#L185-L202) (used by [ReportsView.tsx:397-431](file:///C:/retro/apps/pos/src/renderer/components/ReportsView.tsx#L397-L431), [reportService.ts:345-348](file:///C:/retro/apps/pos/src/main/services/reportService.ts#L345-L348), [escposFormatter.ts:746-751](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L746-L751))
  - CSV Summary missing Net Direct Sales: [reportService.ts:294-301](file:///C:/retro/apps/pos/src/main/services/reportService.ts#L294-L301)

### M5. Inventory wastage and adjustments allow negative stock quantities
- **Plain-English Impact:** Recording `WASTAGE` or a negative `ADJUSTMENT` larger than current stock pushes `inventory_items.current_qty` below zero (e.g., `-5 kg`), displaying negative stock in the table while stock worth silently clamps at `₹0.00`.
- **Exact Citations:** [inventoryService.ts:163](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L163) vs. [inventoryService.ts:85](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L85) and [InventoryView.tsx:40](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L40)

### M6. BMP receipt logo path is not validated on save, and catalog edit forms wipe inputs before refresh finishes
- **Plain-English Impact:**
  1. Selecting or typing an invalid, missing, compressed, or non-1-bit `.bmp` path in Settings saves without error; when printing a bill, `LogoRasterCache` silently catches the parse failure and omits the logo with no warning.
  2. Saving a menu item, variant, or add-on clears the form (`resetMenuItemForm`, `resetVariantForm`, `resetAddonForm`) *before* `await onCatalogUpdated()` completes; if refreshing the catalog throws, `OwnerPinModal` stays open for retry against an already-wiped form.
- **Exact Citations:**
  - Unvalidated BMP save & silent skip: [SettingsAndMenuView.tsx:1520-1544](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1520-L1544), [posQueryService.ts:128-173](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L128-L173), [escposFormatter.ts:357-360](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L357-L360), [escposFormatter.ts:375](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L375)
  - Form reset before async refresh: [SettingsAndMenuView.tsx:866-868](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L866-L868), [SettingsAndMenuView.tsx:1016-1018](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1016-L1018), [SettingsAndMenuView.tsx:1054-1056](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1054-L1056)

### M7. Plaintext Owner PIN cached in `PosBilling` order state & Hold PIN modal closes before save completes
- **Plain-English Impact:** When an Owner enters their PIN for a line discount on an open order, `PosBilling` stores the raw plaintext PIN in `approvedDiscountOwnerPin` component state until the order clears. Separately, when holding a discounted order via `OwnerPinModal`, the modal closes *before* `executeSaveOpenOrder` finishes, so if saving fails (e.g., table already occupied), the error moves to the background banner and the Owner has to re-enter their PIN after fixing the issue.
- **Exact Citations:** [PosBilling.tsx:218](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L218), [PosBilling.tsx:344-351](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L344-L351), [PosBilling.tsx:608](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L608), [PosBilling.tsx:702](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L702), [PosBilling.tsx:1543-1545](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L1543-L1545), [PosBilling.tsx:1770-1783](file:///C:/retro/apps/pos/src/renderer/components/PosBilling.tsx#L1770-L1783)

---

## Minor (Edge Cases, UX Friction & Consistency)

### m1. Error-code mapping mismatches in `humanizePosError`
- **Impact:** Backend throws `MENU_ITEM_ALREADY_EXISTS`, `INVALID_AGGREGATOR_ID`, and `PIN_RATE_LIMITED`, whereas `KNOWN_ERROR_MESSAGES` maps unused codes (`DUPLICATE_MENU_ITEM`, `AGGREGATOR_ID_INVALID`) and omits `PIN_RATE_LIMITED`, showing raw codes or generic fallback text to counter staff.
- **Citations:** [posUi.tsx:16](file:///C:/retro/apps/pos/src/renderer/utils/posUi.tsx#L16), [posUi.tsx:24](file:///C:/retro/apps/pos/src/renderer/utils/posUi.tsx#L24), [posUi.tsx:37-43](file:///C:/retro/apps/pos/src/renderer/utils/posUi.tsx#L37-L43), [posQueryService.ts:352](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L352), [orderService.ts:1181](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1181), [authService.ts:35](file:///C:/retro/apps/pos/src/main/services/authService.ts#L35)

### m2. `OrdersHistory` silently caps results at 500 and hides cash tendered/change details
- **Impact:** Once a busy café exceeds 500 orders, older orders disappear from `OrdersHistory` with no "more results" notice (despite `countRecentOrders` existing in `posQueryService.ts:888`), and Cash payment details show settled amount without tendered/change info.
- **Citations:** [OrdersHistory.tsx:128-133](file:///C:/retro/apps/pos/src/renderer/components/OrdersHistory.tsx#L128-L133), [OrdersHistory.tsx:428-431](file:///C:/retro/apps/pos/src/renderer/components/OrdersHistory.tsx#L428-L431), [OrdersHistory.tsx:821-831](file:///C:/retro/apps/pos/src/renderer/components/OrdersHistory.tsx#L821-L831), [posQueryService.ts:888-902](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L888-L902)

### m3. Inventory total stock worth rounds differently in UI vs. backend summary
- **Impact:** `InventoryView` sums per-row rounded worth while `inventoryService` sums unrounded products and rounds once at the end, causing occasional 1–2 paisa drift between the UI total and `inventory:getSummary`.
- **Citations:** [InventoryView.tsx:201-204](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L201-L204), [inventoryService.ts:84-94](file:///C:/retro/apps/pos/src/main/services/inventoryService.ts#L84-L94)

### m4. `InventoryView` inline adjust lacks `Enter`/`Escape` keys and displays raw DB IDs to Cashiers
- **Impact:** Pressing `Enter` or `Escape` in the inline stock adjustment input does nothing, and when Owner PIN is locked, the Linked Stock column prints internal IDs (`Linked (#12)`).
- **Citations:** [InventoryView.tsx:603-632](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L603-L632), [InventoryView.tsx:647-649](file:///C:/retro/apps/pos/src/renderer/components/InventoryView.tsx#L647-L649)

### m5. `SettingsAndMenuView` menu table shows `₹0.00` for variant items and lists inactive add-ons
- **Impact:** Multi-variant items show `₹0.00` in all 4 price columns in the Settings menu table instead of `"From ₹..."`, and the Menu Item add-on picker lets Owners link `(Inactive)` add-ons.
- **Citations:** [SettingsAndMenuView.tsx:1995-2006](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1995-L2006), [SettingsAndMenuView.tsx:1783-1806](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1783-L1806)

### m6. Settings validation errors do not focus/switch tabs, and photo upload limit mismatches file picker (20 MB vs. 15 MB)
- **Impact:** Saving Settings from another tab after leaving an invalid field on `Café & GST` or `Backups` shows an error banner without switching to the offending tab; also, `dialog:selectFile` previews images up to 20 MB while `uploadMenuItemPhoto` rejects files over 15 MB if the user clicks "Use Full Image".
- **Citations:** [SettingsAndMenuView.tsx:544-558](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L544-L558), [SettingsAndMenuView.tsx:1183-1189](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1183-L1189), [handlers.ts:721](file:///C:/retro/apps/pos/src/main/ipc/handlers.ts#L721), [posQueryService.ts:658](file:///C:/retro/apps/pos/src/main/services/posQueryService.ts#L658)

### m7. Void stock restore ignores `is_active` and Aggregator Credit Note slips print zero-GST lines
- **Impact:** Voiding an order with `restoreStock: true` restores `current_qty` even if that raw stock item was later deactivated (`is_active = 0`), and `formatCreditNoteEscPos` prints `Taxable Value / CGST 2.5% / SGST 2.5%` rows of `Rs.0.00` when voiding a Swiggy/Zomato order.
- **Citations:** [orderService.ts:1422-1426](file:///C:/retro/apps/pos/src/main/services/orderService.ts#L1422-L1426), [escposFormatter.ts:685-690](file:///C:/retro/apps/pos/src/main/printing/escposFormatter.ts#L685-L690)

### m8. `CheckoutModal` keeps manually edited guest name if phone changes, and `updateService.ts` retains `'0.1.1'` fallback
- **Impact:** If a cashier tweaks an auto-filled guest name in Checkout and then fixes a typo in the phone number, the edited name remains attached to the new phone number; additionally `updateService.ts` falls back to `'0.1.1'` instead of reading a current default if `app.getVersion()` is unavailable in tests.
- **Citations:** [CheckoutModal.tsx:283-287](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L283-L287), [CheckoutModal.tsx:359-366](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L359-L366), [CheckoutModal.tsx:769-772](file:///C:/retro/apps/pos/src/renderer/components/CheckoutModal.tsx#L769-L772), [updateService.ts:46](file:///C:/retro/apps/pos/src/main/services/updateService.ts#L46)

---

## Suggested `v0.1.4` Fix Order

1. **Auth & Order Integrity (`B1`, `B2`, `B3`, `m1`):** Move `verifyOwnerPin` rate-limit recording outside rolled-back transactions, allow existing served/KOT-printed lines on open tables to settle when items go Sold Out, stop Quick Add from silently overwriting catalog records, and align `humanizePosError` codes.
2. **Printing & Reports (`M2`, `M3`, `M4`, `m7`):** Format thermal timestamps in local IST time + show cash tendered/change, pre-warm/version the Windows spooler helper DLL, exclude voided orders from `Top Selling Items`, and add `Net Direct Sales` to CSV Summary.
3. **Backoffice & Discount Flows (`M1`, `M5`, `M6`, `M7`, `m3`–`m6`, `m8`):** Sync `has_variants` when all variants are deactivated, validate BMP logos on save, defer form resets until after catalog refresh, guard negative inventory, and clean up minor `OrdersHistory`/`InventoryView`/`SettingsAndMenuView` UX rough edges.
