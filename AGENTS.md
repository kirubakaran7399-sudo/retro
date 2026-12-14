# AGENTS.md — THE RETRO CAFETERIA POS

Guidance for coding agents working in `/mnt/c/Users/acer/THE RETRO CAFETERIA`.

## Project Overview

Offline-first Windows Desktop POS for **THE RETRO CAFETERIA**, built as an npm workspaces monorepo (`packages/shared`, `apps/pos`).
- **Phase 1 (Implemented on `main`):** Electron + React + TypeScript + `better-sqlite3` (WAL) counter POS with keyboard-driven billing, 16-category/98-item official menu, variants & paid add-ons, 5% GST & Section 9(5) aggregator accounting, ATPOS HL-300 80mm thermal printing, stock valuation, rolling `.backup()` snapshots, Credit Notes, and Daily/Monthly GST reports.
- **Phase 2 (Planned):** `apps/relay` + `pdfBuilder.ts` + `whatsappService.ts` automated WhatsApp PDF receipt delivery consuming `whatsapp_outbox` (see `docs/superpowers/plans/2026-12-13-phase2-whatsapp-cloud-relay.md`).

## Repository Layout

- `packages/shared/src/`
  - `types.ts`: Shared domain types matching the 18-table SQLite schema (`Order`, `MenuItem`, `MenuImportPayload`, `RestaurantSettings`, etc.).
  - `gst.ts`: Pure integer-paise tax math (`calculateOrderTotals`), `04:00 AM` business-date rollover (`computeBusinessDate`), April–March Financial Year (`computeFyCode`), `normalizeIndianPhone`, and `formatCurrency`.
- `apps/pos/src/shared/posApi.ts`: Typed `PosApi` IPC contract exposed as `window.posApi`.
- `apps/pos/src/preload/index.ts`: `contextBridge` exposing `posApi` (`contextIsolation: true`, `nodeIntegration: false`).
- `apps/pos/src/main/`
  - `index.ts`: Electron main bootstrap, `userData` SQLite initialization, and daily `.backup()` scheduler.
  - `db/schema.sql`: 18-table SQLite DDL (`staff_users`, `settings`, `categories`, `menu_items`, `menu_item_variants`, `addons`, `menu_item_addons`, `inventory_items`, `stock_movements`, `customers`, `orders`, `order_items`, `order_item_addons`, `credit_notes`, `kots`, `payments`, `whatsapp_outbox`, `counters`).
  - `db/connection.ts`: `openDatabase(dbPath)` enforcing `journal_mode = WAL`, `foreign_keys = ON`, and `busy_timeout = 5000`.
  - `db/pinCrypto.ts`: Salted `scrypt` PIN hashing and `timingSafeEqual` verification.
  - `db/seed.ts` & `db/retro_cafeteria_menu_seed.json`: Official 16-category/98-item seed, `DEFAULT_SETTINGS`, `importMenuFromJson`, `importMenuFromCsv`, and `seedDefaultsIfEmpty`.
  - `services/authService.ts`: `verifyPin`, `verifyOwnerPin`, `updateStaffPin`.
  - `services/orderService.ts`: Atomic `saveOpenOrder`, `moveOrMergeTable`, `cancelKotItem`, `settleOrder`, `voidOrderWithCreditNote`, `resetTestOrdersForLaunchDay`.
  - `services/inventoryService.ts`: `getInventorySummary`, `recordStockMovement`, `upsertInventoryItem`.
  - `services/reportService.ts`: Gross-Invoiced-minus-Credit-Notes `getDailyReport`, `getMonthlyReport`, and formula-safe `exportReportCsv`.
  - `services/backupService.ts`: Atomic `.tmp` + `db.backup()` + rename + rolling retention pruning.
  - `services/posQueryService.ts`: Catalog, settings, staff list, menu/variant/add-on CRUD, order history, and customer lookup.
  - `printing/escposFormatter.ts`: 48-char Font A (24-char double-size) ESC/POS formatters for Tax Invoice, Proforma, Aggregator Slip, Order/Cancel KOT, Credit Note, and 1-bit BMP `LogoRasterCache`.
  - `printing/windowsSpooler.ts`: FIFO `PrintQueue` with 5s `AbortSignal` timeout, `WindowsRawSpoolerTransport` (`winspool.drv` via PowerShell), and `VirtualPreviewTransport`.
  - `ipc/handlers.ts`: All `ipcMain` handlers and `REGISTERED_CHANNELS`.
- `apps/pos/src/renderer/`: React 18 + Tailwind v4 UI (`App.tsx`, `PinLock`, `OwnerPinModal`, `PosBilling`, `VariantAddonModal`, `TableGridModal`, `CheckoutModal`, `OrdersHistory`, `InventoryView`, `ReportsView`, `SettingsAndMenuView`).
- `retro_cafeteria_menu_seed.json`: Root copy of the official 16-category/98-item menu seed.
- `docs/superpowers/specs/` & `docs/superpowers/plans/` & `docs/reviews/`: Authoritative spec, implementation plans, and frontend review report.

## Non-Negotiable Code & Domain Rules

1. **Integer Paise Everywhere:** Never use floats for money (`1 INR = 100 paise`). Preserve `taxable_paise + cgst_paise + sgst_paise + round_off_paise === total_paise` across both `RESTAURANT_5PCT` and `AGGREGATOR_SEC_9_5`.
2. **Channel & GST Separation:**
   - `DINE_IN` (`T1`–`T12` or Pay-First) and `TAKEAWAY` use `RESTAURANT_5PCT` (`SAC 996331`, `RC/<FY>/<seq>`).
   - `SWIGGY` and `ZOMATO` are Takeaway/Delivery only under `AGGREGATOR_SEC_9_5` (0 restaurant CGST/SGST, `AGG/<FY>/<seq>`, `AGGREGATOR_PAYOUT` payment, 4-digit `/^\d{4}$/` `external_aggregator_id`).
3. **Business Day & FY Rollover:** Derive `business_date` and `fy_code` (`Apr 1 – Mar 31`) from `settings.business_day_cutoff_hour` (default `4` = `04:00 AM`). Credit Notes from `voidOrderWithCreditNote` use the void timestamp (`now ?? new Date()`), not the original order date.
4. **Atomic SQLite & Double-Submit Safety:** Keep every multi-table order/inventory/counter mutation inside `db.transaction()`. Maintain `ORDER_ALREADY_SETTLED` checks on backend and synchronous `useRef` locks in UI settlement/hold/PIN handlers.
5. **Owner Authorization Boundaries:**
   - Cashiers (`0000` default) must not retain Owner (`1234` default) unlock state after leaving `Inventory`, `Reports`, or `Settings & Menu`.
   - Enforce `verifyOwnerPin(db, ownerPin)` inside main-process IPC handlers for all mutations and sensitive reads (`staff:list`, `inventory:getSummary`, `reports:*`, `backup:runNow`, `settings:getOwner`). Mask `relay_secret` in public `settings:get`.
6. **Hardware & Printing Constraints:** Target **ATPOS HL-300** (80mm USB, Windows Raw Print Spooler, no WinUSB/Zadig, no cash drawer RJ11 kick, no dynamic UPI QR, `Rs.` default currency, `GS V` auto-cut, non-blocking 5s timeout).
7. **IPC Sync Rule:** Any change to `apps/pos/src/shared/posApi.ts` must update `apps/pos/src/main/ipc/handlers.ts`, `apps/pos/src/preload/index.ts`, and `mockApi` in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx` and `ownerViews.test.tsx`.

## Commands & Environment Notes

- **Typecheck (runs in WSL or Windows):**
  - `npx tsc -p packages/shared/tsconfig.json --noEmit`
  - `npx tsc -p apps/pos/tsconfig.json --noEmit`
- **Tests & Build:**
  - `npm test` (runs `@retro/shared` + `@retro/pos` Vitest suites)
  - `npm --workspace=@retro/pos run build` (`electron-vite build` → `apps/pos/out/`, copying `schema.sql` into `out/main/`)
  - `npm --workspace=@retro/pos run dev` (launches Electron POS in dev mode)
- **Windows vs. WSL Binary Note:** `node_modules` holds platform-specific binaries (`better-sqlite3`, `@rollup/*`, `@esbuild/*`, `electron`). On Windows PowerShell, run `npm rebuild better-sqlite3` before `npm test`, and `npx --yes @electron/rebuild -f -w better-sqlite3 -v 33.4.11` before `npm --workspace=@retro/pos run dev` / `preview`.
