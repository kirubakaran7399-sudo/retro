# Dining Table Continuous Switching Fix Plan (Rev 2)

**Goal:** Eliminate state-sync races and accidental cart-wipe bugs when continuously changing tables for Dine-In orders in `PosBilling` and `TableGridModal`.

**Scope:** Renderer fix (`apps/pos/src/renderer/App.tsx`, `apps/pos/src/renderer/components/PosBilling.tsx`, `apps/pos/src/renderer/components/TableGridModal.tsx`) + Vitest regression tests (`apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`) + 50-iteration Electron Playwright stress verification (`NODE_PATH=... node ...`). Zero IPC (`posApi.ts`) or SQLite schema changes required.

---

## Root Causes Verified (Code Audit + 50x Playwright Run + EGM Round 1)

1. **Loaded Tab + Tapping Free Table Silently Wipes/Detaches (`apps/pos/src/renderer/components/PosBilling.tsx:824-847`):**
   When an open Dine-In order (`activeOpenOrder`) is loaded and the user opens `Dine-In Tables` and taps a free table (e.g., `T2`), `handleSelectTableOrHeld` clears `activeOpenOrder` and empties `cart` to start a blank `T2` order (only prompting if unsaved edits exist).
2. **Stale Snapshots Inside `TableGridModal` (`apps/pos/src/renderer/components/TableGridModal.tsx:46-51`):**
   `moveSourceOrder`, `pendingMergeTarget`, and `pendingProformaOrder` store raw `OrderWithItems` snapshots instead of IDs resolved live from `openOrders`.
3. **Out-of-Order `refreshOpenOrders()`, Missing Move Lock, & Premature `activeOpenOrder` Clear (`apps/pos/src/renderer/App.tsx:110-113`, `PosBilling.tsx:379-392, 874-1025, 1992-2015`):**
   - `refreshOpenOrders()` has no sequence guard (`openOrdersSeqRef`).
   - `PosBilling.tsx:379-392` clears `activeOpenOrder` whenever `openOrders` temporarily lacks `activeOpenOrder.id` (race across `executeSaveOpenOrder`, `handleMoveOrMerge`, `cancelKotItem`, overlapping refreshes, or swallowed refresh errors).
   - `handleMoveOrMerge` has no concurrency lock against concurrent hold/checkout actions and resurrects locally deleted unprinted items (`kotPrintedQty === 0`) during a table merge (`updated.id !== fromOrderId`).

---

## Implementation Plan

### Task 1: Sequence-Guard `refreshOpenOrders` (`apps/pos/src/renderer/App.tsx`)
- Add `openOrdersSeqRef = useRef(0)` in `App`.
- Increment `const seq = ++openOrdersSeqRef.current;` before calling `await window.posApi.getOpenOrders()`, and only call `setOpenOrders(data)` if `seq === openOrdersSeqRef.current`.

### Task 2: Protect `activeOpenOrder` Sync, Move Lock, Merge Reconciliation, & Switch Options (`apps/pos/src/renderer/components/PosBilling.tsx`)
1. **Transition-based external-removal sync (`PosBilling.tsx:379-392`):**
   - Track `observedActiveOrderIdRef = useRef<number | null>(null)` and `movingRef = useRef(false)`.
   - When `activeOpenOrder` is present and `openOrders.some(o => o.id === activeOpenOrder.id)` is true, record `observedActiveOrderIdRef.current = activeOpenOrder.id`.
   - When `!activeOpenOrder`, reset `observedActiveOrderIdRef.current = null`.
   - Only run `clearOrderState()` for external disappearance when `activeOpenOrder` **was previously observed in `openOrders`** (`observedActiveOrderIdRef.current === activeOpenOrder.id`), is now absent in `openOrders`, and neither `holdingRef.current` nor `movingRef.current` is active. This prevents premature wiping during pending/overlapping/failed refreshes across `executeSaveOpenOrder`, `handleMoveOrMerge`, and `cancelKotItem` while preserving external deletion cleanup (e.g., Launch Day Reset).
2. **Concurrency guard & deleted unprinted item reconciliation in `handleMoveOrMerge` (`PosBilling.tsx:874-1025`):**
   - Gate `handleMoveOrMerge` on `if (holdingRef.current || movingRef.current) return;`, set `movingRef.current = true` (`try/finally`), and guard `handleSelectTableOrHeld`, `switchChannel`, `openTableModal`, `openCheckoutModal`, and `executeSaveOpenOrder` with `movingRef.current` alongside `holdingRef.current`.
   - Fix locally deleted unprinted line resurrection on merge (`PosBilling.tsx:909-917`): change `activeOpenOrder.id === updated.id` to `(activeOpenOrder.id === updated.id || activeOpenOrder.id === fromOrderId)`, and iterate `previousServerById.values()` (instead of only `localByOrderItemId.values()`) when `activeOpenOrder.id === fromOrderId && updated.id !== fromOrderId` so locally deleted unprinted lines (`!prevLocal && prevServer.kot_printed_qty === 0`) subtract `prevServer.qty` / `prevServer.discount_paise` from absorbed target lines (removing the line if `nextQty <= 0`).
3. **One-click Start Fresh option (`PosBilling.tsx:777-872`):**
   - Update `handleSelectTableOrHeld` signature to accept `options?: { skipUnsavedConfirm?: boolean }`.
   - When `activeOpenOrder` is set, `!existingOrder`, and `options?.skipUnsavedConfirm` is true, skip `setPendingConfirm` (`confirmModal` for `"Discard unsaved items/changes..."`) and call `applyStartNewTable()` directly.
   - Keep existing unheld-draft behavior when moving onto a selected unheld draft table (`if (!activeOpenOrder && selectedTable === targetTable) setSelectedTable(null)` preserves cart items and detaches the draft from that table).

### Task 3: Live ID Resolution & Move-vs-Start-Fresh Flow (`apps/pos/src/renderer/components/TableGridModal.tsx`)
1. **Update props & ID-based state:**
   - Update `TableGridModalProps.onSelectTable` to `(tableNumber: string, existingOrder: OrderWithItems | null, options?: { skipUnsavedConfirm?: boolean }) => boolean | void`.
   - Store `moveSourceOrderId: number | null`, `pendingMergeIds: { sourceId: number; targetId: number } | null`, `pendingProformaOrderId: number | null`, and `pendingFreeTableSwitch: string | null`.
   - Resolve `moveSourceOrder`, `pendingMergeTarget`, and `pendingProformaOrder` live from `openById` (rebuilt from `openOrders`; for `pendingProformaOrder`, also allow `activeOpenOrder` when IDs match).
   - `useEffect` auto-clears stale IDs if no longer present in `openById` / `activeOpenOrder`, and auto-clears `pendingFreeTableSwitch` if `intent !== 'SELECT'`, `!activeOpenOrder`, `activeOpenOrder.channel !== 'DINE_IN'`, `!activeOpenOrder.table_number`, `pendingFreeTableSwitch === activeOpenOrder.table_number`, or `openByTable.has(pendingFreeTableSwitch)`.
2. **Return boolean from `executeMoveOrMerge` (`TableGridModal.tsx:105-119`):**
   - Change signature to `executeMoveOrMerge(fromOrderId: number, targetTable: string, closeOnSuccess = false): Promise<boolean>`.
   - Keep `mutatingRef.current = true` and `setBusyState(true)`. On `await onMoveOrMerge(...)` success, clear `moveSourceOrderId`, `pendingMergeIds`, and `pendingFreeTableSwitch`; if `closeOnSuccess`, call `onCloseRef.current()`, then return `true`. On error, set `error` and return `false` (keeping modal open so the `role="alert"` banner remains visible).
3. **Free-table tap prompt when an open Dine-In tab is loaded (`TableGridModal.tsx:121-143, 245-355`):**
   - In `handleTableClick(tableNum)`: clear `error`, `pendingProformaOrderId`, and `pendingFreeTableSwitch`. If `moveSourceOrder`, run move/merge (`executeMoveOrMerge(moveSourceOrder.id, tableNum)` — modal stays open). Otherwise, if `intent === 'SELECT' && activeOpenOrder && activeOpenOrder.channel === 'DINE_IN' && activeOpenOrder.table_number && !existing && tableNum !== activeOpenOrder.table_number`, set `pendingFreeTableSwitch(tableNum)` and return without closing.
   - Expand banner container guard (`TableGridModal.tsx:245`) to `{(error || pendingMergeTarget || pendingProformaOrder || pendingFreeTableSwitch) && (`.
   - Render `<div role="region" aria-label="Move or start fresh on table" ...>` with:
     - Heading: `Move ${activeOpenOrder.table_number} to ${pendingFreeTableSwitch}, or start fresh?`
     - Copy: warns explicitly if `activeOrderHasUnsavedEdits` is true that **Start Fresh** discards unsaved cart edits on `${activeOpenOrder.table_number}` (while held items remain open on `${activeOpenOrder.table_number}`), whereas **Move** keeps unsaved edits on `${pendingFreeTableSwitch}`.
     - `Cancel` (`disabled={busy}`): clears `error` and `pendingFreeTableSwitch`.
     - `Start Fresh on ${pendingFreeTableSwitch}` (`disabled={busy}`): verifies `!openByTable.has(target)`, calls `onSelectTable(target, null, { skipUnsavedConfirm: true })`, closes if `!== false`.
     - `Move ${activeOpenOrder.table_number} → ${pendingFreeTableSwitch}` (`disabled={busy}`, `{busy ? 'Moving...' : ...}`, primary `#B83B2A`): verifies `!openByTable.has(target)` and calls `void executeMoveOrMerge(activeOpenOrder.id, target, true)`.
4. **Mutual exclusion & `Escape` precedence (`TableGridModal.tsx:69-91, 217-229, 440-488`):**
   - Clear `pendingFreeTableSwitch` in `Cancel Move`, `Move` card button, `Proforma` card button, `Print Proforma Draft Bill`, and `Move / Merge Current Tab`.
   - `Escape` precedence (`if (mutatingRef.current) return;`): `pendingMergeTarget` -> `pendingProformaOrder` -> `pendingFreeTableSwitch` -> `moveSourceOrder` -> `onCloseRef.current()`.

### Task 4: Verification (`keyboardBilling.test.tsx` + Typecheck + Vitest + Build + 50x Playwright Electron)
1. Add Vitest specs in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`:
   - Loaded tab + free table tap shows **Move vs Start Fresh**, clicking **Move** preserves unsaved cart edits under the new table and closes modal; failed `onMoveOrMerge` keeps modal open with `role="alert"`.
   - Clicking **Start Fresh** (with and without unsaved edits) starts a blank new table in a single click without secondary `<ConfirmModal>`.
   - `TableGridModal` `Escape` precedence and `busy` disabled states across `pendingFreeTableSwitch`.
   - Out-of-order `getOpenOrders()` sequence guard (`App.tsx` / `PosBilling`) + `activeOpenOrder` not prematurely wiped before `openOrders` commits.
2. Run verification commands in `d:\retro2`:
   - `npx tsc -p packages/shared/tsconfig.json --noEmit`
   - `npx tsc -p apps/pos/tsconfig.json --noEmit`
   - `npm test`
   - `npm --workspace=@retro/pos run build`
   - Run 50-iteration Electron Playwright stress test (`$env:TEMP\playwright-test-dining-50x.js`) against built `apps/pos/out/main/index.js` covering continuous free switches, rapid back-to-back moves (`T1 -> ... -> T12`), Move vs Start Fresh (clean & dirty), merges, proforma, holds (`F4`), checkouts (`F8`), and `Esc` cancellations (50/50 pass, 0 console/page errors).
