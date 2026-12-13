# Phase 1: Offline Windows Desktop POS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and verify the offline-first Windows Electron Desktop POS for THE RETRO CAFETERIA covering SQLite WAL persistence, 16-category/95-item menu + variants/add-ons, keyboard-driven counter & table billing, ATPOS HL-300 Windows Raw Print Spooler 80mm printing, stock valuation, rolling backups, Credit Notes, and Daily/Monthly GST reports.

**Architecture:** npm workspace monorepo (`packages/shared`, `apps/pos`). Pure domain logic (5% GST/round-off, `04:00 AM` business-date & FY rollover, atomic SQLite repositories, ESC/POS 48-char formatter) lives in testable TypeScript modules in `packages/shared` and `apps/pos/src/main/`. Electron main process exposes a typed IPC preload bridge to the React + Vite + Tailwind keyboard-first UI.

**Tech Stack:** TypeScript, Electron (`electron-vite` + `electron-builder`), React 18, Tailwind CSS, `better-sqlite3`, Vitest, `tsx` (seed/CLI), Windows `winspool.drv` raw printer spooler bridge.

**Spec:** [2026-12-13-retro-cafeteria-pos-design.md](file:///mnt/c/Users/acer/THE%20RETRO%20CAFETERIA/docs/superpowers/specs/2026-12-13-retro-cafeteria-pos-design.md)

## Global Constraints

- Offline-first Windows 10/11 PC with keyboard + mouse (no touchscreen, no cash drawer RJ11 kick, no petty-cash/expense logging, no dynamic on-screen UPI QR).
- All monetary storage and arithmetic in integer paise (`1 INR = 100 paise`).
- Regular 5% GST-inclusive pricing for `DINE_IN` and `TAKEAWAY` (`SAC 996331`, 2.5% CGST + 2.5% SGST, ₹1 round-off); `SWIGGY` and `ZOMATO` are Takeaway/Delivery only under `AGGREGATOR_SEC_9_5` (excluded from payable 5% GST, `AGG/26-27/xxxx` sequence, `AGGREGATOR_PAYOUT` tender).
- SQLite opened with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`; settlement, counter increments, payments, stock deduction, and `whatsapp_outbox` insert execute in one atomic `db.transaction()`.
- ATPOS HL-300 printing uses Windows Raw Print Spooler API (no WinUSB/Zadig replacement), 48-char Font A, cached 1-bit monochrome bitmap logo, `Rs.` default currency (toggleable to `₹`), auto-cut between Bill and KOT, `*** DUPLICATE ***` on reprints, and 5-second non-blocking timeout.
- Configurable Business Day Cutoff (default `04:00 AM`) determines `business_date`, daily tokens, daily KOTs, Monthly reports, and Financial Year (`Apr 1 – Mar 31`).
- 1 Owner PIN + 1 shared Cashier PIN; inline Owner PIN elevation for discounts, post-KOT item cancellations (`CANCEL KOT`), voids (`CN/26-27/xxxx`), menu/stock edits, Launch Day Reset, and reports.

## Review Focus

1. **Duplicate checkout on rapid double-Enter / double-click:** Checkout handler must lock in-flight settlement per order/cart so pressing `Enter`/`F9` twice never creates two settled invoices or double-deducts stock.
2. **Midnight-to-04:00 AM Financial Year rollover:** An order at `2027-04-01 02:15 AM` (with `04:00 AM` cutoff) must resolve `business_date = 2027-03-31` and `fy_code = '26-27'`, NOT `'27-28'`.
3. **ATPOS HL-300 paper jam / offline printer during checkout:** A 5-second print timeout must surface a non-blocking `"Retry Print"` toast while keeping the settled order, `kot_printed_qty`, and invoice committed cleanly.
4. **Move/Merge tables with partially printed KOTs:** Merging Table `T2` (`kot_printed_qty = 2`) into Table `T5` must preserve each line's `kot_printed_qty` so subsequent KOTs never re-print already-cooked dishes.
5. **Post-KOT reduction below printed qty (`new_qty < kot_printed_qty`):** Cashier attempting to reduce or delete an already-KOT'd item must be blocked without Owner PIN + reason, and approval must emit a `CANCEL KOT` slip and adjust `kot_printed_qty`.

---

## File Structure

- `package.json` — Root npm workspaces (`packages/shared`, `apps/pos`) and test scripts.
- `packages/shared/src/types.ts` — Shared enums, DTOs, Settings, Order, Variant, Addon, Inventory, CreditNote types.
- `packages/shared/src/gst.ts` — `calculateOrderTotals()`, `computeBusinessDate()`, `computeFyCode()`, `formatCurrency()`.
- `packages/shared/src/__tests__/gst.test.ts` — GST invariant, ₹1 round-off, discount, packaging, and `04:00 AM` FY rollover tests.
- `apps/pos/src/main/db/schema.sql` — Complete 18-table SQLite DDL + indexes.
- `apps/pos/src/main/db/connection.ts` — `openDatabase(dbPath)` enforcing WAL, foreign keys, `busy_timeout = 5000`, schema migration.
- `apps/pos/src/main/db/seed.ts` — Placeholder 16-category/95-item seed + JSON/CSV menu importer + default Owner/Cashier PINs & settings.
- `apps/pos/src/main/services/authService.ts` — PIN hashing/verification and inline Owner PIN check.
- `apps/pos/src/main/services/orderService.ts` — Atomic `createOrUpdateOpenOrder`, `settleOrder`, `moveOrMergeTables`, `cancelKotItemWithOwnerPin`, `voidOrderWithCreditNote`, `resetTestOrdersForLaunchDay`.
- `apps/pos/src/main/services/inventoryService.ts` — Purchase In, Wastage/Adjustment, live `getTotalStockWorthPaise()`.
- `apps/pos/src/main/services/reportService.ts` — Daily/Monthly reports (Direct Cash/UPI + 5% GST vs Aggregator Section 9(5) + Credit Notes + Top Items + CSV export).
- `apps/pos/src/main/services/backupService.ts` — `better-sqlite3` `.backup()` daily scheduler + 14–30 rolling retention pruning.
- `apps/pos/src/main/printing/escposFormatter.ts` — 48-char Font A Customer Tax Invoice, Aggregator Slip, Proforma Draft, Order/Cancel KOT, Credit Note, 1-bit BMP raster encoder, auto-cut.
- `apps/pos/src/main/printing/windowsSpooler.ts` — Windows Raw Print Spooler (`winspool.drv` via PowerShell/.NET or native raw helper) + 5s timeout + FIFO queue + virtual preview fallback.
- `apps/pos/src/main/ipc/handlers.ts` & `apps/pos/src/preload/index.ts` — Typed Electron IPC bridge.
- `apps/pos/src/renderer/` — React screens: `PinLock`, `PosBilling` (keyboard shortcuts `F1`–`F5`, `F9`, `Esc`, variant/add-on modal, quick notes, split-line, Table `T1`–`T12` grid), `OrdersHistory` (reprint `DUPLICATE`, void + Credit Note), `InventoryView`, `ReportsView`, `SettingsAndMenuView` (CSV/JSON import, 1-click ATPOS HL-300 Test Print, Backup folder, Launch Day Reset).

---

### Task 1: Workspace Scaffold, Shared Types, GST Math & Business-Date/FY Logic

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `packages/shared/package.json`
- Create: `packages/shared/src/types.ts`
- Create: `packages/shared/src/gst.ts`
- Test: `packages/shared/src/__tests__/gst.test.ts`

**Interfaces:**
- Produces: `calculateOrderTotals(input: TaxInput): TaxBreakdown`, `computeBusinessDate(date: Date, cutoffHour: number): string`, `computeFyCode(businessDate: string): string`, `normalizeIndianPhone(raw: string): string | null`.

- [ ] **Step 1: Write failing tests for 5% GST invariants, Section 9(5), and `04:00 AM` FY rollover**

```ts
import { describe, it, expect } from 'vitest';
import { calculateOrderTotals, computeBusinessDate, computeFyCode, normalizeIndianPhone } from '../gst';

describe('calculateOrderTotals', () => {
  it('maintains taxable + cgst + sgst + roundOff === total across 0..5000 paise', () => {
    for (let gross = 100; gross <= 5000; gross += 13) {
      const res = calculateOrderTotals({ subtotalPaise: gross, packagingPaise: 0, discountPaise: 0, gstLiability: 'RESTAURANT_5PCT' });
      expect(res.taxablePaise + res.cgstPaise + res.sgstPaise + res.roundOffPaise).toBe(res.totalPaise);
      expect(res.totalPaise % 100).toBe(0);
    }
  });

  it('sets zero restaurant GST for SWIGGY/ZOMATO AGGREGATOR_SEC_9_5', () => {
    const res = calculateOrderTotals({ subtotalPaise: 24950, packagingPaise: 1000, discountPaise: 0, gstLiability: 'AGGREGATOR_SEC_9_5' });
    expect(res.cgstPaise).toBe(0);
    expect(res.sgstPaise).toBe(0);
    expect(res.totalPaise).toBe(26000);
  });
});

describe('04:00 AM cutoff & FY rollover', () => {
  it('assigns 2027-04-01 02:15 AM to business_date 2027-03-31 and FY 26-27', () => {
    const bd = computeBusinessDate(new Date('2027-04-01T02:15:00'), 4);
    expect(bd).toBe('2027-03-31');
    expect(computeFyCode(bd)).toBe('26-27');
  });

  it('assigns 2027-04-01 04:00 AM to business_date 2027-04-01 and FY 27-28', () => {
    const bd = computeBusinessDate(new Date('2027-04-01T04:00:00'), 4);
    expect(bd).toBe('2027-04-01');
    expect(computeFyCode(bd)).toBe('27-28');
  });

  it('normalizes 10-digit Indian phone numbers to +91', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('12345')).toBeNull();
  });
});
```

- [ ] **Step 2: Run Vitest to verify failure**
Run: `npm --workspace=@retro/shared test` → Expected: FAIL (module not found).

- [ ] **Step 3: Implement `packages/shared/src/types.ts` and `packages/shared/src/gst.ts`**
Implement exact formulas from Spec Section 5 using integer paise math.

- [ ] **Step 4: Run Vitest to verify pass**
Run: `npm --workspace=@retro/shared test` → Expected: PASS.

- [ ] **Step 5: Commit** (`feat: add shared types, 5% GST math, and 04:00 AM FY rollover logic`)

---

### Task 2: SQLite WAL Database Schema, Connection & Menu Importer / Seed

**Files:**
- Create: `apps/pos/src/main/db/schema.sql`
- Create: `apps/pos/src/main/db/connection.ts`
- Create: `apps/pos/src/main/db/seed.ts`
- Test: `apps/pos/src/main/__tests__/db.test.ts`

**Interfaces:**
- Produces: `openDatabase(dbPath: string): Database`, `importMenuFromJson(db: Database, payload: MenuImportPayload): ImportStats`, `seedDefaultsIfEmpty(db: Database): void`.

- [ ] **Step 1: Write failing tests for WAL/FK pragmas, 18-table creation, and 16-category/95-item JSON importer**
Assert `PRAGMA journal_mode` returns `'wal'`, `PRAGMA foreign_keys` returns `1`, default `settings` include `sac_code = '996331'`, `business_day_cutoff_hour = '4'`, `printer_name = 'ATPOS HL-300'`, and importing a 16-category / 95-item payload with variants & add-ons populates `categories`, `menu_items`, `menu_item_variants`, and `addons` idempotently.

- [ ] **Step 2: Run test to verify failure**
Run: `npm --workspace=@retro/pos test -- db.test.ts` → Expected: FAIL.

- [ ] **Step 3: Create `schema.sql`, `connection.ts`, and `seed.ts`**
Include all 18 tables from Spec Section 4, indexes on `orders(business_date, status)`, `orders(channel)`, `whatsapp_outbox(status, next_retry_at)`, and CSV/JSON menu import parser + placeholder 16-category/95-item seed.

- [ ] **Step 4: Run test to verify pass**
Run: `npm --workspace=@retro/pos test -- db.test.ts` → Expected: PASS.

- [ ] **Step 5: Commit** (`feat: add SQLite WAL schema, defaults, and 95-item menu importer`)

---

### Task 3: Auth Service & Atomic Order Lifecycle (Tokens, Tables, Swiggy/Zomato, Cancel KOT, Credit Notes, Launch Reset)

**Files:**
- Create: `apps/pos/src/main/services/authService.ts`
- Create: `apps/pos/src/main/services/orderService.ts`
- Test: `apps/pos/src/main/__tests__/orderService.test.ts`

**Interfaces:**
- Consumes: `openDatabase`, `calculateOrderTotals`, `computeBusinessDate`, `computeFyCode`.
- Produces:
  - `verifyPin(db, pin): StaffSession | null`, `verifyOwnerPin(db, pin): StaffUser | null`
  - `saveOpenOrder(db, input): OrderWithItems` (supports `T1`–`T12` and `TAKEAWAY` hold, incremental KOT delta `qty - kot_printed_qty`)
  - `moveOrMergeTable(db, fromOrderId, targetTableNumber, staffId): OrderWithItems`
  - `cancelKotItem(db, orderId, orderItemId, newQty, reason, ownerPin): { order, cancelKot }`
  - `settleOrder(db, input): SettledOrderResult` (idempotency guard against duplicate Enter/click, assigns `RC/FY/xxxx` or `AGG/FY/xxxx`, deducts `AUTO_SALE` stock, enqueues `whatsapp_outbox` `PENDING` if phone given)
  - `voidOrderWithCreditNote(db, orderId, reason, restoreStock, ownerPin): { order, creditNote }` (`CN/FY/xxxx`)
  - `resetTestOrdersForLaunchDay(db, ownerPin): void`

- [ ] **Step 1: Write failing tests covering all order state transitions & Review Focus items**
  - Test double-settlement guard: calling `settleOrder` twice on the same already-settled `orderId` throws `ORDER_ALREADY_SETTLED` and does not create a second invoice or deduct stock twice.
  - Test `TABLE_TAB` incremental KOT + `moveOrMergeTable` preserves `kot_printed_qty`.
  - Test `cancelKotItem` rejects Cashier PIN, accepts Owner PIN, records `CANCEL` row in `kots`, and updates `kot_printed_qty`.
  - Test `SWIGGY` order sets `gst_liability = 'AGGREGATOR_SEC_9_5'`, stores 4-digit `external_aggregator_id`, assigns `AGG/26-27/0001` (leaving `RC/26-27/xxxx` untouched), and creates `AGGREGATOR_PAYOUT` payment.
  - Test `voidOrderWithCreditNote` assigns `CN/26-27/0001` and restores stock iff `restoreStock = true`.
  - Test `resetTestOrdersForLaunchDay` deletes orders/KOTs/payments/credit_notes/outbox and resets `counters` while keeping menu, settings, and inventory quantities intact.

- [ ] **Step 2: Run tests to verify failure**
Run: `npm --workspace=@retro/pos test -- orderService.test.ts` → Expected: FAIL.

- [ ] **Step 3: Implement `authService.ts` and `orderService.ts`**
Wrap every state mutation in `db.transaction()`.

- [ ] **Step 4: Run tests to verify pass**
Run: `npm --workspace=@retro/pos test -- orderService.test.ts` → Expected: PASS.

- [ ] **Step 5: Commit** (`feat: implement atomic order lifecycle, variants/addons, cancel KOT, credit notes, and launch reset`)

---

### Task 4: Inventory Valuation, Daily/Monthly Reports & Rolling `.backup()` Service

**Files:**
- Create: `apps/pos/src/main/services/inventoryService.ts`
- Create: `apps/pos/src/main/services/reportService.ts`
- Create: `apps/pos/src/main/services/backupService.ts`
- Test: `apps/pos/src/main/__tests__/inventoryReportsBackup.test.ts`

**Interfaces:**
- Produces:
  - `recordStockMovement(db, input)`, `getInventorySummary(db): { items, totalStockWorthPaise }`
  - `getDailyReport(db, businessDate)`, `getMonthlyReport(db, yearMonth)`, `exportReportCsv(report): string`
  - `runBackupNow(db, backupDir, retentionCount): Promise<string>`

- [ ] **Step 1: Write failing tests**
  - Stock Worth equals `sum(current_qty * unit_cost_paise)` after Purchase In and Wastage.
  - Daily/Monthly report separates Direct `CASH` + `UPI` + `5% GST (CGST + SGST)` from `SWIGGY`/`ZOMATO` `AGGREGATOR_PAYOUT` and subtracts/lists `credit_notes`.
  - `runBackupNow` creates a readable SQLite snapshot via `db.backup()` and prunes backups older than retention count (e.g. keeping latest 14).

- [ ] **Step 2: Run tests to verify failure**
Run: `npm --workspace=@retro/pos test -- inventoryReportsBackup.test.ts` → Expected: FAIL.

- [ ] **Step 3: Implement `inventoryService.ts`, `reportService.ts`, and `backupService.ts`**

- [ ] **Step 4: Run tests to verify pass**
Run: `npm --workspace=@retro/pos test -- inventoryReportsBackup.test.ts` → Expected: PASS.

- [ ] **Step 5: Commit** (`feat: add stock valuation, GST/channel reports, and rolling sqlite backups`)

---

### Task 5: ATPOS HL-300 80mm ESC/POS Formatter & Windows Raw Print Spooler

**Files:**
- Create: `apps/pos/src/main/printing/escposFormatter.ts`
- Create: `apps/pos/src/main/printing/windowsSpooler.ts`
- Test: `apps/pos/src/main/__tests__/printing.test.ts`

**Interfaces:**
- Produces:
  - `encodeMonochromeBmpToEscPos(bmpBuffer: Buffer): Buffer`
  - `formatCustomerBillEscPos(order, settings, options: { isDuplicate?: boolean; isProforma?: boolean; logoRaster?: Buffer }): Buffer`
  - `formatKotEscPos(kot, order, settings, options: { isDuplicate?: boolean }): Buffer`
  - `formatCreditNoteEscPos(creditNote, order, settings): Buffer`
  - `PrintQueue.enqueueRaw(printerName: string, payload: Buffer, timeoutMs?: number): Promise<PrintResult>`

- [ ] **Step 1: Write failing tests for 48-char wrapping, `Rs.`/`₹` toggle, `*** DUPLICATE ***`, auto-cut bytes, 4-digit rider code, and 5s timeout**
Assert ESC/POS buffers include GS V auto-cut sequence (`0x1d 0x56`), wrap >48-char lines cleanly, include FSSAI/GSTIN/SAC `996331`, print variants + paid add-ons + kitchen notes, print `*** CANCEL KOT ***` on cancellation, and resolve `{ ok: false, timedOut: true }` when mock spooler hangs >5s without throwing unhandled rejections.

- [ ] **Step 2: Run tests to verify failure**
Run: `npm --workspace=@retro/pos test -- printing.test.ts` → Expected: FAIL.

- [ ] **Step 3: Implement `escposFormatter.ts` and `windowsSpooler.ts`**
Use Windows Raw Print Spooler (`OpenPrinter` / `WritePrinter` via PowerShell/.NET `winspool.drv` P/Invoke helper or native raw spooler) with FIFO queue and in-memory cached 1-bit logo raster.

- [ ] **Step 4: Run tests to verify pass**
Run: `npm --workspace=@retro/pos test -- printing.test.ts` → Expected: PASS.

- [ ] **Step 5: Commit** (`feat: add ATPOS HL-300 48-char ESC/POS formatter and Windows raw spooler`)

---

### Task 6: Electron IPC Shell, Keyboard-First React POS UI & Installer Verification

**Files:**
- Create: `apps/pos/electron.vite.config.ts`, `apps/pos/src/main/index.ts`, `apps/pos/src/preload/index.ts`, `apps/pos/src/main/ipc/handlers.ts`
- Create: `apps/pos/src/renderer/App.tsx` and feature views (`PinLock`, `PosBilling`, `TableGridModal`, `VariantAddonModal`, `CheckoutModal`, `OrdersHistory`, `InventoryView`, `ReportsView`, `SettingsAndMenuView`)
- Test: `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`

- [ ] **Step 1: Write failing UI interaction test for keyboard-first checkout (`F1`–`F5`, `F9`, `Esc`, Cash change calculator, Split tender, inline Owner PIN for discount)**

- [ ] **Step 2: Run test to verify failure**
Run: `npm --workspace=@retro/pos test -- keyboardBilling.test.tsx` → Expected: FAIL.

- [ ] **Step 3: Implement Electron main/preload IPC & all React screens**
Include 1-click **Test Print Bill + KOT** button in Settings, CSV/JSON 95-item menu importer, backup folder picker, and **Reset Test Orders for Launch Day** button.

- [ ] **Step 4: Run full Phase 1 test suite & build Windows package**
Run: `npm test && npm --workspace=@retro/pos run build` → Expected: all unit/UI tests PASS and `dist/` builds cleanly.

- [ ] **Step 5: Hardware UAT on client PC (ATPOS HL-300)**
Run 1-click Test Print Bill + KOT on physical ATPOS HL-300, verify logo sharpness, `Rs.`/`₹` rendering, auto-cut, and verify `.backup()` file opens cleanly.

- [ ] **Step 6: Commit** (`feat: complete Phase 1 Electron desktop POS UI and IPC`)
