# Warm Retro Light Frontend Redesign & Bug-Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:dispatching-parallel-agents` with the 6 builders (`pos-schema-backend-builder`, `pos-shell-auth-builder`, `pos-menu-grid-builder`, `pos-cart-tables-builder`, `pos-checkout-orders-builder`, `pos-backoffice-tests-builder`) and 3 reviewers (`pos-reviewer-core-shell`, `pos-reviewer-billing-ui`, `pos-reviewer-checkout-backoffice`).

**Goal:** Implement the complete Warm Retro Light UI (`design.md`), fix all 26 audited Phase 1 defects, preserve Phase 2 WhatsApp PDF delivery, and pass all TypeScript + Vitest + Electron checks.

**Spec:** [2026-12-14-frontend-design.md](file:///C:/retro/docs/superpowers/specs/2026-12-14-frontend-design.md) & [2026-12-14-user-pov-logic-review.md](file:///C:/retro/docs/reviews/2026-12-14-user-pov-logic-review.md)

## Global Constraints
- Warm Retro Light tokens (`#FBF6EE`, `#FFFFFF`, `#F3EADA`, `#2B1E16`, `#6E5A4B`, `#D98A1F`, `#B83B2A`, `#2E7D4F`, `#C62828`, `#E3D7C5`), `tabular-nums`, `₹` in UI, `Rs.` default on thermal/PDF receipts.
- **Clean Buttons Rule:** zero `[F2]`/`[F8]` shortcut badges on buttons; shortcuts live in `?` ShortcutsModal (`F2` Search, `F4` Hold, `F8` Confirm Order, `Esc` Close Modal, `Arrow Keys` Grid, `Alt+1..4` Channels).
- **Hard Exclusions:** no printer status dot in top header, no dynamic UPI QR, no cash drawer kick, no petty-cash/expense screen.
- **Database Safety:** Keep `better-sqlite3` Electron `v130` prebuild untouched; run Vitest with `ELECTRON_RUN_AS_NODE=1`.

---

## Shared UI Props Contract (For Parallel Wave 2 Builders)

- **`MenuCatalogPaneProps`** (`apps/pos/src/renderer/components/MenuCatalogPane.tsx`):
  - `items: MenuItemWithDetails[]`
  - `categories: Category[]`
  - `channel: Channel`
  - `isActiveTab: boolean`
  - `externalModalOpen: boolean`
  - `searchInputRef: React.RefObject<HTMLInputElement>`
  - `photoUrlsByPath: Record<string, string>` (or loaded via `window.posApi.readMenuPhotoDataUrl`)
  - `onAddItem: (item: MenuItemWithDetails) => void`
- **`App.tsx` Shell Props:**
  - Passes `session`, `catalog`, `settings`, `openOrders`, `isActiveTab`, `externalModalOpen` (includes Drawer + ShortcutsModal + OwnerPinModal), `onRefreshOpenOrders`, `onPrintResults`, `onStatusMessage`, `onRequestAutoHoldRef` (optional hook for Safe Draft Auto-Hold) to `PosBilling`.
  - Passes `session` (so Cashiers can toggle Menu Availability without `ownerPin`), `ownerPin` (nullable for Cashiers until Raw Stock tab unlocks), `onRequestOwnerPin` (callback to unlock Raw Stock tab via `OwnerPinModal`), `catalog`, `onCatalogUpdated` to `InventoryView`.
  - Passes `onOwnerPinUpdated={(nextPin) => setOwnerPin(nextPin)}` and `onSettingsUpdated={(s) => setSettings({ ...s, relay_secret: '' })}` to `SettingsAndMenuView`.

---

## Wave 1: Schema, Shared Types, Backend Services & IPC (Worker 1 + Reviewer A)

### Task 1: Worker 1 (`pos-schema-backend-builder`)
- **Files:** `packages/shared/src/types.ts`, `packages/shared/src/gst.ts`, `apps/pos/src/main/db/schema.sql`, `connection.ts`, `seed.ts`, `retro_cafeteria_menu_seed.json`, `services/orderService.ts`, `services/posQueryService.ts`, `services/inventoryService.ts`, `services/reportService.ts`, `services/backupService.ts`, `printing/escposFormatter.ts`, `printing/windowsSpooler.ts`, `shared/posApi.ts`, `main/ipc/handlers.ts`, `preload/index.ts`, `main/index.ts`, plus backend unit tests.
- **Scope:**
  1. `types.ts` + `schema.sql` + `connection.ts` migration (`PRAGMA user_version` + `table_info` + `payments` rebuild):
     - Add `'CARD'` to `PaymentMethod` & `payments.method` CHECK.
     - Add `'CANCELLED'` to `OrderStatus` & `orders.status` CHECK.
     - Add `is_veg` (`0 | 1`) and `photo_path` (`string | null`) to `menu_items` / `MenuItem` / `MenuImportItemPayload` / `UpsertMenuItemInputDto`. Auto-tag Non-Veg items (`Chicken`, `Egg`, `Omelette`, `Non-Veg`, `Club Sandwich`) in `retro_cafeteria_menu_seed.json` & `seed.ts`.
     - Add `discount_paise INTEGER NOT NULL DEFAULT 0` to `order_items` / `OrderItem` / `OrderItemInputDto`.
  2. `orderService.ts`:
     - Support `'CARD'` direct payment; allow `discount_paise` per `order_item` (validated `>= 0` and `<= unit_price_paise * qty`, summed into order discount + optional order discount, clamped `<= subtotal + packaging`, Owner PIN still required for any discount `> 0`); validate `packagingPaise >= 0`; throw `INVALID_CUSTOMER_PHONE` if non-empty `customerPhone` fails `normalizeIndianPhone`.
     - `saveOpenOrder`: add optional `skipKot?: boolean` (for Takeaway Hold — saves `OPEN` order without printing KOT until settlement).
     - `cancelKotItem`: when `newQty === 0` leaves 0 items on the order, update `orders SET status = 'CANCELLED', table_number = NULL, settled_at = strftime(...)` preserving `kots`.
  3. `posQueryService.ts`:
     - `getCatalog`: return all `variants` & `addons` (including `is_active: false`) so Settings can re-enable deactivated ones.
     - `toggleMenuItemAvailability(db, menuItemId, isAvailable, auth: { staffId?: number; ownerPin?: string })`: allow active Cashier/Owner `staffId` OR valid `ownerPin`, check `changes === 0` (`MENU_ITEM_NOT_FOUND`).
     - Duplicate-name checks on edit for `upsertMenuItem`, `upsertMenuItemVariant`, `upsertAddon` (and exclude conflicted `(category_id, name)` target on `short_code` check); strict `business_day_cutoff_hour` validation (reject empty/whitespace); escape `%`/`_` in `listRecentOrders` `LIKE` + add optional `status?: OrderStatus` filter.
     - Menu photo upload/remove/data-URL helpers under `userData/menu-photos`.
  4. `inventoryService.ts`: case-insensitive duplicate check on edit (`LOWER(TRIM(name))`), reject sub-`1e-6` movements (`roundQty(qty) === 0`), align Owner error code (`INVALID_OWNER_PIN`).
  5. `reportService.ts`: add `cardTotalPaise`, `directCreditNoteTotalPaise`, `aggregatorCreditNoteTotalPaise`; real calendar date validation (`YYYY-MM-DD`, `YYYY-MM`); include `VOIDED` in `topItems`; fix `exportReportCsv` currency symbol + labels + CN split.
  6. `backupService.ts`: add `getBackupStatus(backupDir)` returning `{ lastBackupAt, lastBackupPath, count }`.
  7. `escposFormatter.ts` & `windowsSpooler.ts`: add `formatDailyZReportEscPos`, `validateLogoBmp`, precompiled `RetroRawPrinter.dll` + `-EncodedCommand`, and `getWindowsPrinterStatus(printerName)` (with virtual fallback on non-win32).
  8. `posApi.ts`, `handlers.ts`, `preload/index.ts`, `main/index.ts`:
     - `main/index.ts`: `backgroundColor: '#FBF6EE'`, call `win.maximize()` on launch.
     - Mask `relay_secret: ''` on `settings:update` return; fix cleared `backupDir` handling in `backup:runNow`; guard `print:reprintBill` against `OPEN`/`CANCELLED` un-invoiced orders; wire `print:dailyZReport`, `print:getPrinterStatus`, `backup:getStatus`, `menu:uploadPhoto`, `menu:removePhoto`, `menu:getPhotoDataUrl`, and updated `menu:toggleAvailability`.
  9. Update backend unit tests and verify `tsc` + backend `vitest` (`ELECTRON_RUN_AS_NODE=1`).

- **Gate:** Reviewer A (`pos-reviewer-core-shell`) audits Wave 1 diff & test output before Wave 2 starts.

---

## Wave 2: Parallel Frontend Builders (Workers 2, 3, 4, 5, 6) + Reviewers A, B, C

1. **Worker 2 (`pos-shell-auth-builder`):** `index.html`, `index.css`, `App.tsx`, `PinLock.tsx`, `OwnerPinModal.tsx`, `ShortcutsModal.tsx` (Warm Retro Light tokens, `48px` header, `260px` drawer, Safe Draft Auto-Hold, masked dots + 3×4 numpad on both Lock & Owner PIN, `?` Shortcuts modal, clear `failedPrints` on lock, `externalModalOpen` includes drawer & shortcuts).
2. **Worker 3 (`pos-menu-grid-builder`):** `MenuCatalogPane.tsx` (64% left column, 44px search + single-match `Enter` + `Text | Photo` toggle, 42px 1-row 16-category scroll strip with `<`/`>` & wheel, Veg/Non-Veg dots, 3px category strip, fixed-position `SOLD OUT` cards, Arrow-key navigation).
3. **Worker 4 (`pos-cart-tables-builder`):** `PosBilling.tsx`, `TableGridModal.tsx`, `VariantAddonModal.tsx` (36% right column, 44px Channel Pills, 4×3 Table Popover with Free/Running/elapsed time + Move/Merge + Proforma, Swiggy/Zomato pickup bar + `0% GST (Sec 9(5))`, compact 1-row cart items, Row Customize with Add-ons/Notes/Variants/Line Discount/Remove/Split, Totals with CGST/SGST/Round-Off/20px Grand Total, 52px `Hold` / `Confirm Order`, `F2`/`F4`/`F8`/`Esc`/`Alt+1..4`, fixes for hold-race/empty-tab/reset-sync/move-merge).
4. **Worker 5 (`pos-checkout-orders-builder`):** `CheckoutModal.tsx`, `OrdersHistory.tsx` (Large Total Payable header, `Cash`/`UPI`/`Card`/`Split` + Aggregator 1-click, `Exact | ₹100 | ₹200 | ₹500`, `Balance Still Due`/`Change to Return`, discount clamp & negative-input block, phone validation & WhatsApp sync, Orders status tabs `All | Running | Settled | Voided`, Right Slide-Over Detail Panel with full breakdown + Reprint DUPLICATE/KOT/CN + Void Credit Note + Phase 2 `WA` status/`Retry WA`).
5. **Worker 6 (`pos-backoffice-tests-builder`):** `InventoryView.tsx`, `ReportsView.tsx`, `SettingsAndMenuView.tsx` (2-tab Inventory with Cashier-accessible `Menu Availability (98)` + Owner-gated `Raw Stock & Valuation`, Reports with 5 KPI cards + `Print Daily Z-Report` + CSV, 5-tab Settings preserving Relay settings + Launch Day Reset + live ATPOS status + photo upload + Owner PIN sync + `relay_secret` safe loading). Then update `keyboardBilling.test.tsx` + `ownerViews.test.tsx` once Workers 2–6 finish.

## Wave 3: Peer Reviews & Final Verification
- Reviewer A reviews Worker 2; Reviewer B reviews Workers 3 & 4; Reviewer C reviews Workers 5 & 6.
- Run full `npx tsc -p` (all 3 workspaces), full Vitest suites (`@retro/shared`, `@retro/relay`, `@retro/pos` under `ELECTRON_RUN_AS_NODE=1`), `electron-vite build`, and live Electron smoke check via REA `capture_electron_scenario`.
