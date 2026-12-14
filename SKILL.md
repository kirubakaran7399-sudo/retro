---
name: retro-cafeteria-pos
description: >-
  Use when modifying, debugging, testing, importing menus into, or extending
  THE RETRO CAFETERIA Electron POS codebase (billing, GST/Credit Notes, SQLite
  WAL schema, 80mm thermal printing, or Phase 2 WhatsApp Cloud Relay).
---

# THE RETRO CAFETERIA POS — Engineering Skill

Operational and development reference for the `@retro/shared` + `@retro/pos` codebase.

## 1. Adding or Modifying Order, GST & Table Workflows

Touch files in strict dependency order:
1. **Pure Math & Types (`packages/shared/src/`):** Update `types.ts` and `gst.ts` (`calculateOrderTotals`, `computeBusinessDate`, `computeFyCode`). Verify `taxablePaise + cgstPaise + sgstPaise + roundOffPaise === totalPaise` in `packages/shared/src/__tests__/gst.test.ts`.
2. **Atomic Persistence (`apps/pos/src/main/services/orderService.ts`):**
   - Wrap mutations in `db.transaction()`.
   - Preserve `kot_printed_qty` on `saveOpenOrder` and `moveOrMergeTable`.
   - Route any reduction below `kot_printed_qty` strictly through `cancelKotItem` (requires Owner PIN + reason, emits `CANCEL` KOT).
   - Assign `RC/<FY>/xxxx` or `AGG/<FY>/xxxx` only on transition to `SETTLED` (`ORDER_ALREADY_SETTLED` guard prevents duplicate settlement).
   - `voidOrderWithCreditNote` assigns `CN/<FY>/xxxx` using `now ?? new Date()` and restores `AUTO_SALE` stock via `VOID_RESTORE` only when `restoreStock === true`.
3. **Billing UI (`apps/pos/src/renderer/components/`):**
   - `PosBilling.tsx` stays mounted across tab switches (`isActiveTab` gates `F1`–`F5`, `F9`, `Esc`).
   - Blur `searchInputRef` and guard `searchInputRef` `Enter` behind `anyModalOpen` whenever `CheckoutModal`, `VariantAddonModal`, `TableGridModal`, `Split Line`, or `OwnerPinModal` opens.
   - Keep `isKotLocked` (`kotPrintedQty > 0`) locking variants, add-ons, and kitchen notes in `VariantAddonModal.tsx`.

## 2. Importing or Updating the Official Menu (`retro_cafeteria_menu_seed.json`)

- **Canonical Data:** `retro_cafeteria_menu_seed.json` (root & `apps/pos/src/main/db/retro_cafeteria_menu_seed.json`) holds 16 categories, 98 items, 2 variants (`Club Sandwich` `Veg`/`Non-Veg`), and 3 add-ons (`Extra Cheese`, `Extra Mayo`, `Add Ice Cream Scoop`).
- **Supported JSON Formats:** `normalizeMenuImportPayload` in `apps/pos/src/main/db/seed.ts` accepts both `camelCase` (`dineInPricePaise`, `pricePaise`, `addonNames`) and `snake_case` (`dine_in_price_paise`, `price_paise`, `allowed_addons`, `is_available`, `null` platform overrides).
- **Replacement Semantics:**
  - `importMenuFromJson(db, payload, { replaceExisting: true })` (used by `menu:importJson` in `handlers.ts`) deletes unreferenced omitted categories/items/add-ons and deactivates (`is_available = 0` / `is_active = 0`) any omitted rows referenced by historical orders.
  - `seedDefaultsIfEmpty(db)` automatically upgrades an untouched legacy sample DB (when `orders` count is `0` and `Signatures` is absent).
- **Menu CRUD & Stock Linking:** `upsertMenuItem`, `upsertMenuItemVariant`, and `upsertAddon` in `posQueryService.ts` support `stockItemId` linking (`AUTO_SALE` stock deduction on settlement) and enforce unique non-empty `short_code`s and non-negative integer paise.

## 3. Adding or Updating Electron IPC Channels

When changing any method on `PosApi`:
1. Update the interface & DTOs in `apps/pos/src/shared/posApi.ts`.
2. Register the handler AND add the channel string to `REGISTERED_CHANNELS` in `apps/pos/src/main/ipc/handlers.ts` (call `requireOwnerAuth(ownerPin)` for any Owner-only mutation, report, inventory read, backup, or staff list).
3. Expose the method in `apps/pos/src/preload/index.ts`.
4. Update `mockApi` in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx` and `apps/pos/src/renderer/__tests__/ownerViews.test.tsx`, then verify with `npx tsc -p apps/pos/tsconfig.json --noEmit`.

## 4. ATPOS HL-300 80mm Printing & Backups

- **Formatting (`apps/pos/src/main/printing/escposFormatter.ts`):**
  - Normal Font A wraps at `48` columns (`LINE_WIDTH = 48`); `doubleSize(true)` (`GS ! 0x11`) wraps at `24` columns (`DOUBLE_SIZE_LINE_WIDTH = 24`).
  - Reprinted `VOIDED` bills include `*** DUPLICATE ***` and `*** VOIDED / CANCELLED ***`.
  - `encodeMonochromeBmpToEscPos` validates `pixelOffset >= 14 + dibHeaderSize` and clamps width to `576px`; `LogoRasterCache` caches by path + mtime.
- **Spooling (`apps/pos/src/main/printing/windowsSpooler.ts`):**
  - `PrintQueue` serializes jobs FIFO with a 5000ms `AbortSignal` timeout so hung PowerShell `winspool.drv` (`DOCINFOA` `CharSet.Ansi`) processes terminate cleanly and surface a non-blocking `"Retry Print"` toast (`rawBase64`).
- **Backups (`apps/pos/src/main/services/backupService.ts`):**
  - `runBackupNow` writes `db.backup(tmpPath)` to `*.sqlite.tmp`, atomically renames on success, and prunes `retro-pos-*.sqlite` beyond `retentionCount` (`>= 1`).

## 5. Verification Checklist

1. **TypeScript:** `npx tsc -p packages/shared/tsconfig.json --noEmit && npx tsc -p apps/pos/tsconfig.json --noEmit`
2. **Unit & UI Suites (on Windows host matching `node_modules`):**
   - `npm rebuild better-sqlite3` (if previously rebuilt for Electron)
   - `npm test` (`@retro/shared` `gst.test.ts`; `@retro/pos` `db.test.ts`, `orderService.test.ts`, `inventoryReportsBackup.test.ts`, `printing.test.ts`, `keyboardBilling.test.tsx`, `ownerViews.test.tsx`)
3. **Electron Build / Launch (on Windows host):**
   - `npx --yes @electron/rebuild -f -w better-sqlite3 -v 33.4.11`
   - `npm --workspace=@retro/pos run build` or `npm --workspace=@retro/pos run dev`
   - In **Settings & Menu**, verify **Test Print Bill + KOT** on **ATPOS HL-300**, **Backup Now**, and **Reset Test Orders for Launch Day**.
4. **Phase 2 Readiness:** See `docs/superpowers/plans/2026-12-13-phase2-whatsapp-cloud-relay.md` when ready to implement `pdfBuilder.ts`, `whatsappService.ts`, and `apps/relay`.
