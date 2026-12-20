# Orders Page Bugfixes Implementation Plan

> **Superseded PIN rule (`v0.1.8+`):** Staff and Owner PINs are now strictly 4 ASCII digits (`0–9`) only across all UI inputs, backend auth, and MCP schemas.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or parallel worker agents (`fix -> check -> fix -> check`) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve all 6 Major and 14 Minor Orders-page bugs (`[O-01]`–`[O-16]`) across `OrdersHistory.tsx`, `posUi.tsx`, IPC/preload, `whatsappService.ts`, and `escposFormatter.ts` with full TypeScript and Vitest verification.

**Architecture:** Keep `orders:listRecent` (`limit: 500`) backward-compatible and expose existing `countRecentOrders` on `'orders:countRecent'`; harden `retryOutboxItem` against non-settled/aggregator orders; add `{ isDuplicate?: boolean }` to `formatCreditNoteEscPos`; expand `humanizePosError` for `: <id>` and Orders/Outbox error codes; and fix all UI/accessibility/polling/modal issues inside `OrdersHistory.tsx`.

**Tech Stack:** Electron 33, React 18, TypeScript, Tailwind CSS v4, SQLite (`better-sqlite3`), Vitest, React Testing Library.

**Spec:** [2026-12-18-orders-page-bugfixes-design.md](file:///d:/retro2/docs/superpowers/specs/2026-12-18-orders-page-bugfixes-design.md)

## Global Constraints
- Integer paise everywhere; no float math for money.
- Preserve `AGENTS.md` IPC Sync Rule: `PosApi` (`apps/pos/src/shared/posApi.ts`) changes must update `handlers.ts`, `preload/index.ts`, and `mockApi` in `keyboardBilling.test.tsx`, `ownerViews.test.tsx`, and `batch3Ui.test.tsx`.
- Keep backend `verifyOwnerPin` before `db.transaction()` intact; client `4–8` digit PIN checks prevent malformed submits from burning lockout quota without weakening backend enforcement.
- Use `ELECTRON_RUN_AS_NODE=1` with `.\node_modules\electron\dist\electron.exe .\node_modules\vitest\vitest.mjs run` on Windows for `@retro/pos` and `@retro/mcp` Vitest runs if `better_sqlite3.node` targets Electron ABI 130.

## Review Focus
- `CANCEL` KOT `items_json` uses `cancelledQty`/`newQty` (no `qty` field); verify both `ORDER` and `CANCEL` KOT payloads render quantities accurately without `undefined×`.
- Silent WhatsApp polling must never trigger `setLoading(true)` or overwrite unrelated `errorState`, and must stop when selection/filters change or status leaves `PENDING`/`PROCESSING`.
- Void modal focus trap must not break when `voiding === true` disables all buttons (`focusables.length === 0`), and post-void focus must fall back cleanly after the `Void (Credit Note)` trigger unmounts.
- `batch3Ui.test.tsx` (`m2`) mocks 500 orders and asserts `/latest 500 shown/i`; verify both `> 500` (`countRecentOrders = 550`) shows the cap notice and `=== 500` (`countRecentOrders = 500`) hides it.
- `humanizePosError` colon-suffix regex must mask `UNKNOWN_CODE: 123` while preserving normal text like `UPI: ...`.

---

### Task 1: Backend, Printing & IPC Contract (`[O-02]`, `[O-10]`, `[O-11]`)

**Files:**
- Modify: `apps/pos/src/shared/posApi.ts`
- Modify: `apps/pos/src/preload/index.ts`
- Modify: `apps/pos/src/main/ipc/handlers.ts`
- Modify: `apps/pos/src/main/services/whatsappService.ts`
- Modify: `apps/pos/src/main/printing/escposFormatter.ts`
- Test: `apps/pos/src/main/__tests__/whatsappOutbox.test.ts`, `apps/pos/src/main/__tests__/printing.test.ts`, `apps/pos/src/main/__tests__/db.test.ts`

**Interfaces:**
- Produces:
  - `PosApi.countRecentOrders(options?: { businessDate?: string; query?: string; status?: OrderStatus }): Promise<number>` on channel `'orders:countRecent'`
  - `formatCreditNoteEscPos(creditNote: CreditNote, order: OrderWithItems, settings: RestaurantSettings, options?: { isDuplicate?: boolean }): Buffer`
  - `retryOutboxItem(db: Database.Database, outboxId: number): WhatsappOutboxItem` throwing `'OUTBOX_ORDER_VOIDED'` or `'OUTBOX_NOT_APPLICABLE'` for non-settled/aggregator orders.

- [ ] **Step 1:** Write failing unit tests in `whatsappOutbox.test.ts` (rejecting `retryOutboxItem` on `VOIDED`, `CANCELLED`, `AGGREGATOR_SEC_9_5`, and `SKIPPED` rows) and `printing.test.ts` (`formatCreditNoteEscPos(..., { isDuplicate: true })` prints `*** DUPLICATE ***` above `*** CREDIT NOTE ***`; default omits it).
- [ ] **Step 2:** Run those targeted main tests to verify failure.
- [ ] **Step 3:** Implement:
  - Add `'orders:countRecent'` in `REGISTERED_CHANNELS` + `ipcMain.handle` (`handlers.ts`), `countRecentOrders` in `posApi.ts` and `preload/index.ts`.
  - Update `retryOutboxItem` in `whatsappService.ts` with `SKIPPED` + `orders` status/liability guards.
  - Update `formatCreditNoteEscPos` in `escposFormatter.ts` and pass `{ isDuplicate: true }` in `handlers.ts` (`print:reprintCreditNote`).
- [ ] **Step 4:** Re-run `whatsappOutbox.test.ts`, `printing.test.ts`, and `db.test.ts` to verify PASS.

---

### Task 2: Error Humanization & Orders Page UI (`[O-01]`–`[O-09]`, `[O-11]`–`[O-16]`)

**Files:**
- Modify: `apps/pos/src/renderer/utils/posUi.tsx`
- Modify: `apps/pos/src/renderer/components/OrdersHistory.tsx`

**Interfaces:**
- Consumes: `window.posApi.countRecentOrders(...)` from Task 1.
- Produces: Complete `[O-01]`–`[O-16]` fixes in `OrdersHistory.tsx` and `humanizePosError` in `posUi.tsx`.

- [ ] **Step 1:** Update `apps/pos/src/renderer/utils/posUi.tsx`:
  - Add the 14 `KNOWN_ERROR_MESSAGES` entries (`ORDER_NOT_FOUND`, `OUTBOX_NOT_FOUND`, `KOT_NOT_FOUND`, `CREDIT_NOTE_NOT_FOUND`, `ORDER_NOT_SETTLED`, `ORDER_NOT_INVOICED`, `OUTBOX_ALREADY_SENT`, `OUTBOX_PROCESSING`, `OUTBOX_ORDER_VOIDED`, `OUTBOX_NOT_APPLICABLE`, `VOID_REASON_REQUIRED`, `CANCEL_REASON_REQUIRED`, `MENU_ITEM_UNAVAILABLE`, `TABLE_ALREADY_OCCUPIED`).
  - Update fallback regex at line 57 to `/^[A-Z][A-Z0-9_]{2,}$|^[A-Z0-9]+_[A-Z0-9_]+(?::\s*.+)?$/`.
- [ ] **Step 2:** Update `apps/pos/src/renderer/components/OrdersHistory.tsx`:
  - `[O-01]` Add `'CANCELLED'` to `StatusFilterTab`, `STATUS_TABS`, empty state, and `'Cancelled / Closed'` timestamp label (`line 686`).
  - `[O-02]` Fetch `listRecentOrders` + `countRecentOrders` in `Promise.all`, compute `safeTotal` and `isTruncated`, display exact count without `+`.
  - `[O-03]` Use `queryRef.current` in `handleRefresh`, `handleRetryWhatsapp`, and `handleVoidSubmit`; reset `setShowAll(false)` in `clearFilters()`.
  - `[O-04]` Clear `orders` & `totalMatchingOrders` on `loadOrders` failure; suppress empty-state row when `errorState !== null`.
  - `[O-05]` Render KOT History cards (`ORDER` `qty` vs `CANCEL` `cancelledQty`, `itemNameSnapshot`, `addons`, `notes`, `cancel_reason`, `"No KOTs printed"` when `kots.length === 0`).
  - `[O-06]` Hide `Taxable Value` for `AGGREGATOR_SEC_9_5`; format `+` on positive `round_off_paise`.
  - `[O-07]` Use `currencySymbol || '₹'`, add `gap-3` and `min-w-0 break-words`, hide empty Panel Actions footer when `hasPanelActions` is false, add `max-h-36 overflow-y-auto`.
  - `[O-08]` Void PIN digits-only `0–9` up to 8 chars, `'Owner PIN is required.'` vs `'Owner PIN must be 4 to 8 digits.'`, clear `voidError` on edits, clear `voidOwnerPin` on failure, `disabled={voiding}` on inputs, preserve native `Enter` on `Clear`/`Backspace` + `onMouseDown` focus guard.
  - `[O-09]` `voidDialogRef` (`tabIndex={-1}`), `Tab` trap handling `focusables.length === 0`, and post-load `isConnected` focus restoration fallback.
  - `[O-11]`–`[O-13]` Hide `Retry WA` unless `status === 'SETTLED' && outbox.status === 'FAILED'`, render attempt/next-retry/sent metadata + `break-words`, run silent bounded post-retry polling (`watchingWaOrderId`, 6×2.5s), and wire context-aware `errorState` `Retry` + Dismiss (`X`).
  - `[O-15]`–`[O-16]` External `[role="dialog"]` `Escape` guard + `e.stopImmediatePropagation()`, `text-[#2B1E16]` on `bg-[#D98A1F]`, `aria-current`, `focus-visible` row outline, and `transition active:translate-y-[1px]` button feedback.

---

### Task 3: Renderer Test Mocks, Regression Tests & Full Verification

**Files:**
- Modify: `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`
- Modify: `apps/pos/src/renderer/__tests__/ownerViews.test.tsx`
- Modify: `apps/pos/src/renderer/__tests__/batch3Ui.test.tsx`
- Modify: `apps/pos/src/renderer/__tests__/posUi.test.tsx`

- [ ] **Step 1:** Update `mockApi` in `keyboardBilling.test.tsx`, `ownerViews.test.tsx`, and `batch3Ui.test.tsx` to include `countRecentOrders`, and update `batch3Ui.test.tsx:312` (`550` for `> 500` cap notice).
- [ ] **Step 2:** Add targeted regression tests in `posUi.test.tsx`, `ownerViews.test.tsx`, and `batch3Ui.test.tsx` covering every Review Focus item and `[O-01]`–`[O-16]`.
- [ ] **Step 3:** Run all 4 `tsc --noEmit` checks and all Vitest suites (`@retro/shared`, `@retro/pos`, `@retro/relay`, `@retro/mcp`); review diff with fresh Check agent and fix any findings (`fix -> check -> fix -> check`).
