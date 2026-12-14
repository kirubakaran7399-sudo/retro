# THE RETRO CAFETERIA POS — Phase 1 Bug-Fix & UI Redesign Design

**Date:** 2026-12-14  
**Status:** Draft for Approval  
**Source Audit:** [2026-12-14-user-pov-logic-review.md](file:///C:/retro/docs/reviews/2026-12-14-user-pov-logic-review.md)  
**Skills Applied:** `design-taste-frontend`, `redesign-existing-projects`, `frontend-design`, `nodejs-backend-patterns`, `ponytail`, `superpowers`

---

## 1. Intent & Why

Phase 1 of **THE RETRO CAFETERIA POS** has 26 verified user-facing logic, security, printing, and layout defects ([2026-12-14-user-pov-logic-review.md](file:///C:/retro/docs/reviews/2026-12-14-user-pov-logic-review.md)) plus generic Tailwind styling that breaks at `1024×700` and lacks clear typographic/numeric alignment. This design resolves every verified defect at its root cause (Ponytail minimalism) and applies an intentional, offline-ready cafeteria counter visual system without breaking any keyboard shortcuts (`F1`–`F5`, `F9`, `Esc`), IPC contracts, or Phase 2 WhatsApp outbox features.

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  1. Eliminate all 9 critical counter/money/security defects, 9 major keyboard/backoffice/printing defects, and 8 layout/UX mistakes in [2026-12-14-user-pov-logic-review.md](file:///C:/retro/docs/reviews/2026-12-14-user-pov-logic-review.md).
  2. Apply an intentional dark espresso-charcoal & warm brass-amber visual system (`tabular-nums` on every rupee amount, clear button press feedback, visible `focus-visible` rings, scroll-safe `max-h-[90vh]` modals, clean `<1024px` fallback).
  3. Keep every existing keyboard workflow (`F1`–`F5`, `F9`, `Enter`, `Esc`, PinLock digit typing) faster and race-free.
  4. Leave automated regression tests for every bug fixed.
- **Non-Goals:**
  - Changing SQLite schema (`schema.sql`), GST math (`packages/shared/src/gst.ts`), or Phase 2 `apps/relay` API.
  - Loading external web fonts or remote image assets (must work 100% offline in Electron).
  - Adding new business features beyond fixing the 26 audited defects and upgrading UI/UX polish.
- **Anti-Goals:**
  - Decorative animations, glassmorphism blur clutter, or hover tilt effects that slow down rapid counter billing.
  - Duplicating logic or introducing unnecessary abstraction wrappers (`ponytail` rule).

## 3. Constraints

- **Offline-first Electron (`1024×700` min window):** No external CDN fonts/images; all CSS stays in Tailwind v4 (`apps/pos/src/renderer/index.css`) + semantic JSX.
- **IPC Sync Rule (`AGENTS.md`):** Any DTO/IPC signature change updates `posApi.ts`, `handlers.ts`, `preload/index.ts`, `keyboardBilling.test.tsx`, and `ownerViews.test.tsx` together.
- **Integer Paise & Auth Boundaries:** Never mask/drop Owner PIN verification; never leak `relay_secret` into `App.tsx` shared state.

## 4. Approaches Considered

1. **Option A — Logic & Layout Fixes Only:** Patches the 26 bugs inside the existing Tailwind `slate-950` classes. Fastest, minimal diff, leaves generic default styling and inconsistent spacing intact.
2. **Option B — Full Bug-Fix Pass + Intentional Visual Redesign (Chosen):** Fixes all 26 defects at their root causes AND upgrades typography, color tokens, numeric alignment (`tabular-nums`), modal scroll/focus ergonomics, and responsive counter layout using `design-taste-frontend`, `redesign-existing-projects`, `frontend-design`, and `ponytail`.
3. **Option C — Critical Data-Loss Fixes Only:** Fixes only items #1–#9 and printing (#18), leaving backoffice, keyboard races, and layout defects broken.

## 5. Visual Design System (`apps/pos/src/renderer/index.css` & components)

### Color Palette (5 Core Tokens)
- `--bg-canvas`: `#121110` (warm espresso-charcoal canvas)
- `--bg-surface`: `#1B1917` (panel/card/modal surface, warm gray family)
- `--bg-elevated`: `#262320` (input wells, hover states, secondary buttons)
- `--border-subtle`: `#332E2A` (crisp 1px rules separating zones)
- `--accent-amber`: `#E5A93C` (primary actions, active tab, active channel; hover `#EEB955`)
- Semantic states: `--status-ok` `#34D399`, `--status-danger` `#F87171`, `--text-primary` `#F5F2ED`, `--text-muted` `#A39B90`.

### Typography & Numeric Alignment
- **UI & Headings:** `'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif` with tighter negative tracking (`tracking-tight`) on totals/headers and clear `500`/`600`/`700` weight hierarchy (sentence case on labels; avoid noisy all-caps everywhere).
- **Money, Counts, Codes & Invoices:** `tabular-nums` utility (`font-variant-numeric: tabular-nums`) on all prices, GST rows, table totals, stock quantities, and reports; monospace (`font-mono`) for invoice numbers, short codes, and rider codes.

### Layout & Motion Principles
- **Responsive Counter Split (`PosBilling`):** Two-column grid at `lg:` (`>= 1024px`), with bounded `max-h-[48vh]` on the cart panel below `lg` so menu search/grid never collapses.
- **Quiet, Tactile Feedback:** `transition-colors duration-150`, `active:scale-[0.98]` press response on menu cards and keypad buttons, `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C]/70` for keyboard navigation, and `max-h-[90vh] overflow-y-auto` on every modal.
- **Semantic HTML & Accessibility:** `<header>`, `<nav>`, `<main>`, `<aside>` (`cart-panel`), `<section>`, proper `role="dialog"` / `aria-modal="true"` / `role="alert"`.

## 6. Architecture & Defect Remediation Plan

### A. Billing, Checkout & Modal Logic (`PosBilling`, `CheckoutModal`, `TableGridModal`, `VariantAddonModal`, `OwnerPinModal`, `PinLock`, `App`, `orderService`)
1. **Unmodified open-order settlement (#1):** In `PosBilling.handleSettleConfirm`, omit `items` (`items: hasUnsavedOrderEdits(cart, activeOpenOrder) ? toOrderItemsPayload() : undefined`) when settling an unmodified open order so `settleOrder` keeps stored `order_items` prices and availability.
2. **Hold-order cart race (#2):** Lock channel switching, menu clicks, cart edits, Tables, and Clear Order while `holdingOrder` is `true` (and guard `F1`–`F5` shortcuts on `!holdingOrder`), and snapshot whether the cart changed before calling `clearOrderState()`.
3. **Unsaved qty edits on Move/Merge (#3):** In `handleMoveOrMerge`, preserve unsaved `qty` deltas on existing `orderItemId` lines when merging `cart` with `hydrateCartFromOrder(updated)` (or block/warn & merge cleanly by `orderItemId` delta).
4. **Empty `OPEN` order after cancelling last KOT item (#4):** In `orderService.cancelKotItem`, when all `order_items` reach `0` (`remainingItems === 0`), mark the un-invoiced order `status = 'VOIDED'` (`invoice_number = NULL`, `settled_at = now`) so the table is freed while keeping the `CANCEL` KOT audit row in `kots`. In `PosBilling`, when `cancelKotItem` returns `items.length === 0` or `status !== 'OPEN'`, clear `activeOpenOrder` and `selectedTable` and refresh `openOrders`. In `OrdersHistory`, display un-invoiced `VOIDED` rows as `CANCELLED #<id>` and only render **Reprint Bill / Voided Bill** when `Boolean(order.invoice_number)` (matching the `print:reprintBill` backend guard).
5. **Launch-Day Reset stale cart (#5):** Add `useEffect` in `PosBilling` watching `openOrders`: if `activeOpenOrder` exists and is no longer in `openOrders`, clear `activeOpenOrder`, `cart`, `selectedTable`, and reset order state.
6. **Variant & Add-on deactivation + Cart edit (#11):**
   - In `getCatalog(db)` (`posQueryService.ts`), return all `menu_item_variants` and `addons` (ordered by `sort_order, id`) with `is_active: boolean`.
   - In `upsertMenuItemVariant` (`posQueryService.ts`), set `has_variants = 1` when `activeCount > 0`, and **preserve** `has_variants = 1` when `activeCount === 0` so deactivating all variants in Settings keeps the item un-sellable (`isItemSellable` returns `false` when `has_variants && activeVariants.length === 0`) instead of reverting to a `Rs.0.00` base item; `importMenuFromJson` continues to set `has_variants = 0` explicitly when re-importing a single-price item.
   - `PosBilling` and `VariantAddonModal` only allow selecting `is_active === true` variants/add-ons; if an unprinted cart line holds a newly deactivated `initialVariantId`, `VariantAddonModal` displays a warning and selects the first active variant (or blocks confirm if none are active) instead of sending `variantId: null`.
   - `SettingsAndMenuView` displays an `(Inactive)` badge and allows toggling inactive Variants and Add-ons back to active.
7. **De-clutter & harden keyboard/modal handlers (#14):**
   - `PinLock.tsx`: use a `pinRef` + `submitPinRef` so `keydown` `useEffect` registers once (`[]` deps), and replace the hardcoded plaintext default PINs (`Owner: 1234 • Cashier: 0000`) on the lock screen with a neutral prompt (`Contact Owner if you need a PIN reset`).
   - `PosBilling.tsx`: stabilize `keydown` listener with refs or proper deps; on `Enter` in search, select exact `short_code` match (if sellable) or first sellable item (`filteredItems.find(isItemSellable)`); let `OwnerPinModal` and `CheckoutModal` own `Escape` when open instead of closing them from `PosBilling` (only handle `Escape` in `PosBilling` for `splitLineTarget` / `showTableModal` / `variantModalState` when not busy); add `<form>` / `Enter` submit to `Split Line` modal.
   - `OwnerPinModal.tsx`: add `submittingRef` synchronous lock and `disabled={submitting}` on `Close` and `Cancel`.
8. **Checkout math, discount clamp, phone & customer name (#8, #9, #21, #26):**
   - In `CheckoutModal`, clamp `discountPaise` to `subtotalPaise + effectivePackagingPaise` (`Math.min(rawDiscountPaise, maxDiscountPaise)`), and show inline feedback if clamped.
   - Sanitize numeric inputs (`Discount`, `Packaging`, `Split Cash/UPI`, `Cash Tendered`) so negative values are rejected/stripped rather than displayed negatively while calculating `0`.
   - When `customerPhone` changes, clear `customerName` if the previously looked-up customer no longer matches (unless manually edited for the new phone); validate non-empty `customerPhone` with `normalizeIndianPhone` and show an inline error before settling instead of silently dropping WhatsApp receipts!
   - Replace hardcoded `₹{denom}` with `${currencySymbol}{denom}` and reset all `CheckoutModal` state/refs when `isOpen` becomes `true`.
9. **PosBilling layout, prices & Tables modal (#15, #19, #20, #22):**
   - Show minimum active variant price (`Math.min(...activeVariants.map(...))`) on `"From ..."` variant cards.
   - Display `Round-off` row in `PosBilling` totals panel when `roundOffPaise !== 0` (matching `CheckoutModal`).
   - Count only `DINE_IN` open orders on the `Tables (T1–T12)` badge and only `TAKEAWAY` open orders on `Held Orders`; pass `initialMode` or show clear header `"Tables & Held Orders"` + disable `Move` / `Close` buttons while `busy` in `TableGridModal`.
   - Fix `< lg` flex overflow on `cart-panel`.

### B. Backoffice (`App`, `OrdersHistory`, `InventoryView`, `ReportsView`, `SettingsAndMenuView`) & Backend Services
10. **Owner PIN sync & `relay_secret` isolation (#6, #7):**
    - `SettingsAndMenuView` accepts `onOwnerPinUpdated(newPin: string)` so changing the `OWNER` PIN updates `ownerPin` in `App.tsx` immediately.
    - `handlers.ts` `settings:update` masks `relay_secret: ''` in its return value (or `SettingsAndMenuView` keeps `relay_secret` locally inside its own state and passes `{ ...updated, relay_secret: '' }` to `onSettingsUpdated`!). And `SettingsAndMenuView` blocks `Save Settings` until `getOwnerSettings` resolves (or preserves dirty fields instead of clobbering them, and never sends `relay_secret: ''` if `ownerSettingsLoaded` is false unless explicitly cleared by the user).
11. **Menu CRUD & Import fixes (#10, #12, #13, #16, #24):**
    - `SettingsAndMenuView` preserves `editingMenuItemAvailable` instead of hardcoding `true`; clears `editingMenuItemId` / `editingAddonId` after Menu Import; displays separate `Swiggy` and `Zomato` prices in the Menu table; renders inline errors near the active card/modal + scrolls or anchors `errorBanner` visibly (`sticky top-0 z-10`); calls `onStatusMessage` on availability toggle; adds `Escape` close + `max-h-[90vh] overflow-y-auto` to Variant Manager.
    - `posQueryService.ts`: check duplicate names cleanly before `UPDATE` in `upsertMenuItem`, `upsertMenuItemVariant`, and `upsertAddon` (throwing friendly `MENU_ITEM_ALREADY_EXISTS` / `VARIANT_ALREADY_EXISTS` / `ADDON_ALREADY_EXISTS`); exclude conflicted `(category_id, name)` target row when validating `short_code` on create; check `changes === 0` in `toggleMenuItemAvailability`; reject blank/non-numeric `business_day_cutoff_hour` instead of coercing `""` to `0`.
    - `handlers.ts` (`backup:runNow`): distinguish cleared `backupDir` (`typeof backupDir === 'string'` -> if empty, use `options.defaultBackupDir` rather than stale `settings.backup_dir`!).
12. **Orders History (#14, #18, #25):**
    - Add `useRef` submit lock on `handleVoidSubmit`; track active print keys as a `Set<string>` (`printingKeys`) instead of a single string so parallel reprints never unlock prematurely; add `Escape` handler + `max-h-[90vh] overflow-y-auto` to Void modal; guard `print:reprintBill` in `handlers.ts` against `OPEN` / un-invoiced orders.
    - Cancel pending debounce timer when manually clicking Refresh/Voiding to avoid duplicate fetches; display customer name/phone and item add-ons/notes in the table; escape `%` / `_` in SQL `LIKE`; show a clear `"Showing latest 100 matching orders"` indicator when `orders.length === 100`.
13. **Inventory (#12, #17, #23, #26):**
    - Check case-insensitive duplicate name (`LOWER(TRIM(name))`) on both create AND edit in `inventoryService.upsertInventoryItem` and `InventoryView`.
    - Validate `roundQty(qty)` (`Math.round(qty * 1e6) / 1e6 !== 0`) before logging movements; unify Stock Worth rounding (round per item consistently or document exact sum) and standardize Owner error code (`INVALID_OWNER_PIN`).
    - Add `requestIdRef` race guard in `InventoryView.loadSummary`, plus `Escape` and `max-h-[90vh] overflow-y-auto` on Inventory modals.
14. **Reports (#17):**
    - Validate real calendar dates (`YYYY-MM-DD` / `YYYY-MM`) in both `ReportsView` and `reportService` (rejecting `2026-02-31`, `2026-13`); disable `Export CSV` when `error` is set or `report` is `null`; include `VOIDED` orders in `topItems` (`status IN ('SETTLED', 'VOIDED')`) to match Gross Sales.
    - Join `orders.gst_liability` on `credit_notes` in `reportService.ts` (`SalesReportDto`) to expose `directCreditNoteTotalPaise` and `aggregatorCreditNoteTotalPaise` accurately (including 100%-discounted Direct voids), update `ReportsView.tsx` and `exportReportCsv` (`Direct Invoiced Orders`, currency symbol from settings, Direct vs. Aggregator CN split, and Net Direct Total), and update `makeReport` in `ownerViews.test.tsx` + `keyboardBilling.test.tsx`.
15. **ATPOS HL-300 Windows Spooler (#18):**
    - Replace `-Command` multi-line C# string with `-EncodedCommand` (UTF-16LE Base64) and compile/cache `RetroRawPrinter.dll` in `os.tmpdir()` (only compiling once per app version/run via `Add-Type -OutputAssembly` or `Add-Type` fallback) so every print job executes in milliseconds instead of burning the 5s timeout running `csc.exe`.

## 7. Verification Strategy

- Update/add unit & React Testing Library specs covering every fixed bug (`orderService.test.ts`, `inventoryReportsBackup.test.ts`, `printing.test.ts`, `keyboardBilling.test.tsx`, `ownerViews.test.tsx`).
- Verify `npx tsc -p` across all 3 workspaces, full Vitest suite (`@retro/shared`, `@retro/relay`, `@retro/pos` under Electron runtime), production `electron-vite build`, and live Electron boot/interaction check via REA (`capture_electron_scenario`).
