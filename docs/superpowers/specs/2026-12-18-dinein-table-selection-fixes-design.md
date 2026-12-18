# Dine-In & Table Selection Bugfixes Design (`v0.1.7`)

**Date:** 2026-12-18  
**Target Area:** Billing Page Dine-In Workflow & Table Grid (`PosBilling.tsx`, `TableGridModal.tsx`)  
**Scope:** Fix all **9 verified bugs/logical errors** across Dine-In channel switching, table selection, Hold/Confirm flows, Proforma discount approval, Move/Merge cart synchronization, last-KOT cancellation, and modal UX, **and completely remove Pay-First (No Table) from Dine-In billing**.

---

## 1. Problem Statement & Motivation

Auditing the Dine-In and Table Grid flow across `apps/pos/src/renderer/components/PosBilling.tsx` and `apps/pos/src/renderer/components/TableGridModal.tsx` revealed 9 logical defects and UX collisions:

1. **Silent table loss on channel switch (`PosBilling.tsx`):** Selecting a Dine-In table (e.g., `T3`) with unsaved cart items and then switching to `Takeaway`, `Swiggy`, or `Zomato` silently wipes `selectedTable` without confirmation.
2. **Stalled Hold flow when no table is selected (`PosBilling.tsx`):** Clicking **Hold (`F4`)** without a selected table opens `TableGridModal`, but picking a free table (e.g., `T4`) only selects the table without saving the order or sending the KOT.
3. **Self-discard prompt on currently loaded table (`PosBilling.tsx`):** With an active running table loaded (e.g., `T2`) and unsaved edits in the cart, opening `TableGridModal` and tapping `T2` triggers *"Discard unsaved changes?"* instead of keeping the already-loaded tab active.
4. **Overlapping dialogs on Discard confirmation (`PosBilling.tsx` + `TableGridModal.tsx`):** Returning `false` from `onSelectTable` keeps `TableGridModal` open behind `ConfirmModal`, creating two simultaneous `z-50` `role="dialog"` layers competing for `Esc` and focus traps.
5. **Confusing Pay-First UI & `COUNTER_PAY` Dine-In mismatch (`TableGridModal.tsx` + `PosBilling.tsx`):** `Pay-First (No Table)` highlights in green when no table mode was explicitly chosen while the header badge still reads `Dine-In • Select Table`, and Dine-In currently allows settling without a table instead of directing table-less counter orders to **Takeaway**.
6. **Unsaved qty/discount drift & duplication on Table Merge (`PosBilling.tsx`):** When merging source order `fromOrderId` (`T1`) into an occupied target (`T2`) where the line merged into `T2` (changing `orderItemId`), local unsaved `qtyDelta` / `discountDelta` either creates a duplicate line with `discountPaise: 0` or drops negative/discount-only edits.
7. **Proforma "Save Tab & Print Proforma" fails on unapproved discounts (`PosBilling.tsx` + `TableGridModal.tsx`):** Saving a tab from the Proforma prompt calls `executeSaveOpenOrder(undefined, true, true)` without checking `totalDiscountPaise > 0 && !discountIsPreApproved`, causing `OWNER_PIN_REQUIRED_FOR_DISCOUNT` instead of opening `OwnerPinModal`.
8. **Last printed KOT cancellation wipes unsaved new items (`PosBilling.tsx`):** Cancelling the last printed KOT item (`res.order.status === 'CANCELLED'`) invokes `clearOrderState()`, discarding any newly added unprinted cart lines (`!l.orderItemId`).
9. **TableGridModal confirmation visibility, error clearing, & formatting (`TableGridModal.tsx`):** Clicking **Cancel Move** (or cancelling banners / pressing `Esc`) leaves stale error banners visible, confirmation banners (`pendingMergeTarget` / `pendingProformaOrder`) scroll out of sight when scrolled down to `T9–T12`, internal error codes aren't passed through `humanizePosError`, and currency formatting ignores the `currencySymbol` prop.

---

## 2. Goals, Non-Goals & File Boundary

### Goals
- Remove **Pay-First (No Table)** completely from Dine-In billing (`TableGridModal.tsx` and Dine-In hold/settlement entrypoints in `PosBilling.tsx`); Dine-In always bills against `T1–T12` (`TABLE_TAB`), while walk-in no-table orders use **Takeaway**.
- Resolve all **9 Dine-In & Table Selection bugs** cleanly in `PosBilling.tsx` and `TableGridModal.tsx`.
- Update affected renderer unit/integration tests and add regression tests for every fixed flow.

### Non-Goals & Guardrails
- **Preserve backend & IPC compatibility:** Do **not** alter `orderService.ts` (`saveOpenOrder`/`settleOrder`), `posApi.ts`, `preload/index.ts`, or `mcp` tool schemas (`COUNTER_PAY` remains supported in backend/MCP/service tests).
- **No unrequested UI redesign:** Keep existing layout colors, warm retro theme, and shortcut keys (`F2`, `F4`, `F8`, `Alt+1..4`).

### Target Scope & File Boundary
- **Modified:**
  - `apps/pos/src/renderer/components/PosBilling.tsx`
  - `apps/pos/src/renderer/components/TableGridModal.tsx`
  - `apps/pos/src/renderer/__tests__/batch3Ui.test.tsx`
  - `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`
- **Created / Deleted:** None.

---

## 3. Alternatives Considered

| Decision Area | Chosen Approach | Rejected Alternative | Reason for Rejection |
| :--- | :--- | :--- | :--- |
| **Pay-First Removal Boundary** | Remove Pay-First UI and enforce table selection in `PosBilling.tsx` / `TableGridModal.tsx`, leaving `orderService.ts` unchanged. | Reject `DINE_IN` + `COUNTER_PAY` inside `orderService.ts` and `mcp`. | Breaks existing backend/MCP/service tests and historical assumptions without user need; `PosBilling` is the billing gatekeeper. |
| **Auto-Hold & Auto-Checkout Control** | Track `tableModalIntent` (`'SELECT' \| 'HOLD' \| 'CHECKOUT'`) inside `PosBilling.tsx`. | Lift cart, discount, and Owner-PIN submission into `TableGridModal.tsx`. | Violates separation of concerns and duplicates `PosBilling` submission locks inside a presentational table grid modal. |
| **Discard Confirmation Dialog Collision** | Close `TableGridModal` (`setTableModalIntent(null)`) before opening `ConfirmModal`. | Render a second inline Discard banner inside `TableGridModal.tsx`. | Duplicates `ConfirmModal` UX and breaks consistency with channel-switch and Clear confirmations. |
| **Table Merge Cart Sync** | Reconcile client `qty` & `discountPaise` deltas in `handleMoveOrMerge` against matching `mergedLines` entries in place. | Auto-save `activeOpenOrder` before `moveOrMergeTable`, or append separate duplicate lines. | Auto-saving prematurely fires extra kitchen KOTs (or fails on unapproved discounts) mid-merge; separate lines duplicate identical items in the cart. |

---

## 4. Architecture & Detailed Behavioral Specification

### 4.1 Table Grid Intent State (`PosBilling.tsx`)

Replace boolean `showTableModal` with explicit intent state:

```ts
type TableModalIntent = 'SELECT' | 'HOLD' | 'CHECKOUT';
const [tableModalIntent, setTableModalIntent] = useState<TableModalIntent | null>(null);
const showTableModal = tableModalIntent !== null;
```

Update modal/reset integration points in `PosBilling.tsx`:
- Update `anyModalOpen` to use `showTableModal` (`tableModalIntent !== null`) and `Boolean(pendingOwnerApproval)` instead of `pendingHoldOwnerApproval`.
- Update the external `openOrders` sync `useEffect` (`PosBilling.tsx:376-388`) to also reset `setTableModalIntent(null)` and `setPendingOwnerApproval(null)` if `activeOpenOrder` vanishes externally.
- Update `openTableModal(intent: TableModalIntent = 'SELECT')`: update line 1108 badge click from `onClick={openTableModal}` to `onClick={() => openTableModal('SELECT')}`, and update `handleHoldOpenOrder` (`line 685`) to call `openTableModal('HOLD')`.
- Update `executeSaveOpenOrder(overrideOwnerPin?: string, keepOrderLoadedAfterSave = false, throwOnError = false, overrideTableNumber?: string | null)`: resolve `const savedTable = overrideTableNumber ?? selectedTable;` **before** checking `if (savedChannel === 'DINE_IN' && !savedTable)` (calling `openTableModal('HOLD')` if still `null`).

Behavior inside `handleSelectTableOrHeld(tableOrTakeaway: string, existingOrder: OrderWithItems | null)`:
1. **Already-loaded order check (fixes both `TableGridModal` and `Held Takeaway` popover):**
   - If `existingOrder && activeOpenOrder && existingOrder.id === activeOpenOrder.id`: close `TableGridModal` (`setTableModalIntent(null)`) / Held popover without prompting Discard or altering `cart`. If `tableModalIntent === 'HOLD'`, run the normal Hold flow for that active table; if `tableModalIntent === 'CHECKOUT'`, open Checkout for that active table.
2. **Switching to another existing open order (`existingOrder !== null`) or starting a free table when an `activeOpenOrder` is loaded:**
   - If `hasUnsavedOrderEdits(cart, activeOpenOrder)`: **close `TableGridModal` first** (`setTableModalIntent(null)`) and open `ConfirmModal` (*"Discard unsaved changes?"*) returning `false` so two `z-50` dialogs never overlap. Confirming applies the switch; clicking *Keep Working* returns to the unsaved cart.
   - If `!hasUnsavedOrderEdits(cart, activeOpenOrder)`: load that table (or start the free table) cleanly, closing `TableGridModal`. Even under `HOLD` or `CHECKOUT` intent, tapping a *different* occupied table simply loads that running table without auto-holding or auto-settling another table's tab.
3. **Picking a free table (`existingOrder === null && !activeOpenOrder`):**
   - Under `'SELECT'` intent (including changing unheld `selectedTable` from `T3` to `T4` while draft items exist): sets `channel = 'DINE_IN'`, `selectedTable = tableOrTakeaway`, closes `TableGridModal`, and keeps draft items in cart.
   - Under `'HOLD'` intent: sets `channel = 'DINE_IN'`, `selectedTable = tableOrTakeaway`, closes `TableGridModal`, and immediately either opens `OwnerPinModal` (`setPendingOwnerApproval({ kind: 'HOLD', tableNumber: tableOrTakeaway })`) if `totalDiscountPaise > 0 && !discountIsPreApproved`, or calls `executeSaveOpenOrder(undefined, false, false, tableOrTakeaway)`.
   - Under `'CHECKOUT'` intent: sets `channel = 'DINE_IN'`, `selectedTable = tableOrTakeaway`, closes `TableGridModal`, resets `setCheckoutSubmitting(false)`, and opens Checkout (`setShowCheckoutModal(true)`).

### 4.2 Remove Pay-First Completely (`TableGridModal.tsx` & `PosBilling.tsx`)

- **`TableGridModal.tsx`:**
  - Remove the `Pay-First (No Table)` button/region (`!moveSourceOrder` block) and `handlePayFirstClick`.
  - Type `onSelectTable: (tableNumber: string, existingOrder: OrderWithItems | null) => boolean | void` cleanly without `null as unknown as string`.
  - Accept optional `intent?: 'SELECT' | 'HOLD' | 'CHECKOUT'` prop to tailor the header subtitle (`'HOLD'`: *"Select a free table (T1–T12) to hold order & send KOT, or tap a running table to load it."*; `'CHECKOUT'`: *"Select a free table (T1–T12) to proceed to checkout, or tap a running table to load it."*).
- **`PosBilling.tsx`:**
  - `openCheckoutModal()`: if `channel === 'DINE_IN' && !selectedTable`, call `openTableModal('CHECKOUT')` and return without opening `CheckoutModal`.
  - `handleSettleConfirm`: enforce `if (channel === 'DINE_IN' && !selectedTable) { throw new Error('Select a table (T1–T12) before settling a Dine-In order.'); }` as defense-in-depth (since backend `settleOrder` does not reject `tableNumber: null` on `TABLE_TAB`), and pass `orderMode: isAggregator ? 'AGGREGATOR' : channel === 'DINE_IN' ? 'TABLE_TAB' : 'COUNTER_PAY'`.

### 4.3 Confirm Dropping Selected Table on Channel Switch (`PosBilling.tsx`)

In `switchChannel(nextChannel, openTableAfter)`:
- When `channel === 'DINE_IN'` and switching to a non-`DINE_IN` channel (`nextChannel !== 'DINE_IN'`):
  - If `activeOpenOrder && activeOpenOrder.channel !== nextChannel && hasUnsavedOrderEdits(cart, activeOpenOrder)`: keep existing `"Discard unsaved changes?"` confirm prompt.
  - Else if `!activeOpenOrder && selectedTable !== null && cart.length > 0`: prompt `ConfirmModal` using display label `const nextLabel = CHANNEL_PILLS.find((c) => c.channel === nextChannel)?.label ?? nextChannel;` with:
    - `title: 'Clear selected table?'`
    - `message: \`Switch to ${nextLabel} and clear selected table ${selectedTable}? Your cart items will stay with updated prices.\``
    - `confirmLabel: 'Clear Table & Switch'`
    - `cancelLabel: 'Keep Table'`
    - `onConfirm`: calls `applyChannelSwitch()` (which clears `selectedTable` and reprices cart lines for `nextChannel`).

### 4.4 Shared Owner Approval for Hold & Proforma (`PosBilling.tsx` & `TableGridModal.tsx`)

Replace `pendingHoldOwnerApproval: boolean` with:

```ts
type PendingOwnerApproval =
  | { kind: 'HOLD'; tableNumber: string | null }
  | { kind: 'PROFORMA'; orderId: number };
const [pendingOwnerApproval, setPendingOwnerApproval] = useState<PendingOwnerApproval | null>(null);
```

- **`handleHoldOpenOrder`:** Passes `{ kind: 'HOLD', tableNumber: selectedTable }` when `totalDiscountPaise > 0 && !discountIsPreApproved` (keeping `tableNumber: null` valid for `TAKEAWAY` holds).
- **`handleSaveActiveForProforma(targetOrderId: number)`:** Passed to `TableGridModal` via `onSaveActiveOrder={activeOpenOrder ? () => handleSaveActiveForProforma(activeOpenOrder.id) : undefined}` (`onSaveActiveOrder?: () => Promise<OrderWithItems | null>` stays zero-arg):
  - If `cart.length === 0`: throws `new Error('Add at least one item before saving and printing Proforma.')` (surfaces in `TableGridModal` instead of silently returning `null`).
  - If `totalDiscountPaise > 0 && !discountIsPreApproved`: closes `TableGridModal` (`setTableModalIntent(null)`), sets `setPendingOwnerApproval({ kind: 'PROFORMA', orderId: targetOrderId })`, and returns `null`.
  - Otherwise calls `executeSaveOpenOrder(undefined, true, true)`.
- **`TableGridModal.tsx`:** In `handleProformaWithSave`, if `await onSaveActiveOrder()` returns `null` without throwing, calls `setPendingProformaOrder(null); return;` so pending banner state resets cleanly when Owner-PIN handoff takes over.
- **`OwnerPinModal` rendering:**
  - When `pendingOwnerApproval.kind === 'HOLD'`: preserve `title="Approve Discount to Hold Order"`, `confirmLabel="Approve & Hold"`, and call `executeSaveOpenOrder(ownerPin, false, true, pendingOwnerApproval.tableNumber)`.
  - When `pendingOwnerApproval.kind === 'PROFORMA'`: render `title="Approve Discount & Print Proforma"`, `description={\`Enter Owner PIN to authorize the ${formatCurrency(totalDiscountPaise, UI_CURRENCY)} discount, save the tab, and print the Proforma Draft Bill.\`}`, `confirmLabel="Approve & Print Proforma"`. On confirm: `const saved = await executeSaveOpenOrder(ownerPin, true, true); if (!saved) return; const targetId = pendingOwnerApproval.orderId; setPendingOwnerApproval(null); try { await handlePrintProforma(targetId); } catch { /* errorBanner already set by handlePrintProforma */ }`.

### 4.5 Deterministic Table Merge Cart Sync & Last KOT Cancel (`PosBilling.tsx`)

- **Table Merge (`handleMoveOrMerge`):**
  When `activeOpenOrder.id === fromOrderId && updated.id !== fromOrderId` (source `T1` merged into occupied target `T2`), for each `prevLocal` in `localByOrderItemId.values()` whose `orderItemId` is absent from `updatedIds`:
  1. Look up `prevServer = previousServerById.get(prevLocal.orderItemId)`. If missing, skip.
  2. Compute `delta = prevLocal.qty - prevServer.qty` and `discountDelta = prevLocal.discountPaise - (prevServer.discount_paise ?? 0)`. If `delta === 0 && discountDelta === 0`, skip.
  3. Find the best matching line in `mergedLines` by server item/variant/notes/addons (`targetBaseSig = buildBillingLineSignature(prevServer.menu_item_id, prevServer.variant_id, prevServer.notes, (prevServer.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })), 0)` matching `buildBillingLineSignature(l.menuItemId, l.variantId, l.notes, l.addons, 0)`), preferring an entry whose `qty >= prevServer.qty && discountPaise >= (prevServer.discount_paise ?? 0)` (falling back to the first matching entry).
  4. If found at `matchIdx`: update `mergedLines[matchIdx]` in place (`nextQty = Math.max(match.kotPrintedQty, match.qty + delta)`, `nextDiscount = Math.max(0, Math.min(match.discountPaise + discountDelta, computeLineUnitTotalPaise(match) * nextQty))`).
  5. Otherwise, if `delta > 0`: append `{ ...prevLocal, localId: createLocalId(), orderItemId: undefined, kotPrintedQty: 0, qty: delta, discountPaise: Math.min(Math.max(0, discountDelta), computeLineUnitTotalPaise(prevLocal) * delta) }`.
- **Last KOT Cancel (`cancelKotItem` `onConfirm`):**
  When `res.order.status === 'CANCELLED' || res.order.items.length === 0`:
  - Compute `const unsavedNewLines = cart.filter((l) => !l.orderItemId);`.
  - If `unsavedNewLines.length === 0`: call `clearOrderState()`, `setCancelKotTarget(null)`, and `onStatusMessage(\`Cancelled last KOT item (${reason}) — table freed\`)`.
  - If `unsavedNewLines.length > 0`: call `bumpCartVersion()`, `setActiveOpenOrder(null)`, `setCart(unsavedNewLines)`, `setErrorBanner(null)`, `setCancelKotTarget(null)`, and `onStatusMessage(\`Cancelled last KOT item (${reason}) — unsaved items kept in cart\`)` (preserving `selectedTable` and unsaved lines).

### 4.6 `TableGridModal` Sticky Banners, Error Handling, & Currency (`TableGridModal.tsx`)

- Restructure the modal container to `flex flex-col max-h-[90vh]` without outer `overflow-y-auto`:
  - Fixed header (`px-5 pt-5 pb-3 border-b border-[#E3D7C5]`): title, intent-aware subtitle, `Cancel Move` (`setMoveSourceOrder(null); setPendingMergeTarget(null); setError(null);`), Close button.
  - Fixed banner region (`px-5`): `error` alert, `pendingMergeTarget`, `pendingProformaOrder` — always visible without scrolling even when interacting with `T9–T12`.
  - Scrollable grid region (`flex-1 min-h-0 overflow-y-auto px-5 py-2`): padding protects `ring-2` selection/focus rings on edge cards (`T1`, `T4`, `T9`, `T12`) from clipping.
  - Fixed footer (`px-5 pb-5 pt-3 border-t border-[#E3D7C5]`): active tab Proforma / Move actions when `activeOpenOrder?.channel === 'DINE_IN' && !moveSourceOrder`.
- Wrap all 3 `catch` blocks (`executeMoveOrMerge`, `handleProformaClick`, `handleProformaWithSave`) with `humanizePosError`, and clear `setError(null)` on `Cancel Move`, inline `Cancel` buttons (`pendingMergeTarget` / `pendingProformaOrder`), `Move` button clicks, and step-back `Escape`.
- Use the `currencySymbol` prop (`currencySymbol = UI_CURRENCY`) in `formatCurrency(...)`. (When mounted from `PosBilling`, `settings.currency_symbol` (`Rs.`) is displayed; standalone `<TableGridModal>` defaults to `'₹'`.)

---

## 5. Risks & Mitigations

1. **Stale closure on auto-Hold / auto-Checkout after picking table:** `setSelectedTable('T4')` inside `handleSelectTableOrHeld` does not update `selectedTable` synchronously within the click callback.  
   - *Mitigation:* Pass `tableNum` explicitly into `executeSaveOpenOrder(..., tableNum)` (checked before `!savedTable`) and `PendingOwnerApproval = { kind: 'HOLD', tableNumber: tableNum }`; for `'CHECKOUT'`, batch `setSelectedTable(tableNum)` with `setTableModalIntent(null)` and `setShowCheckoutModal(true)`.
2. **`handlePrintProforma` throws after `saveOpenOrder` succeeds in Owner-PIN Proforma flow:** `PosBilling.tsx:917` rethrows after calling `setErrorBanner`.  
   - *Mitigation:* Wrap `handlePrintProforma(targetId)` in `try/catch` inside `OwnerPinModal.onConfirm` after closing `OwnerPinModal`, preventing re-entry of an already-saved order.
3. **External `openOrders` reset while intent or approval modal is open:** Launch Day Reset removes `activeOpenOrder` asynchronously.  
   - *Mitigation:* Clear `setTableModalIntent(null)` and `setPendingOwnerApproval(null)` inside the `openOrders` sync `useEffect`.
4. **Existing `batch3Ui.test.tsx` (`UI-2/UI-4`) asserts clicking `Pay-First (No Table)`:**  
   - *Mitigation:* Update `batch3Ui.test.tsx` (`UI-2/UI-4`) to assert `Pay-First (No Table)` is **not rendered** in `TableGridModal` and update `onSelectTable` / `Proforma` / `Esc` assertions cleanly.

---

## 6. Verification Plan

1. **Unit & UI Tests (`batch3Ui.test.tsx`, `keyboardBilling.test.tsx`):**
   - Update `batch3Ui.test.tsx` `UI-2/UI-4`: verify `Pay-First (No Table)` button is absent, Proforma save error surfaces cleanly, and `Esc` closes during pending print.
   - Add regression tests in `keyboardBilling.test.tsx`:
     - Hold (`F4`) without table -> pick free table -> immediately calls `saveOpenOrder` with `tableNumber` and sends KOT (and opens `OwnerPinModal` if unapproved discount exists).
     - Confirm Order (`F8`) without table -> pick free table -> opens `CheckoutModal` and settles as `TABLE_TAB` with selected `tableNumber`.
     - Switching channel while unheld `selectedTable` has items prompts confirmation before clearing table.
     - Clicking already-loaded table does not prompt Discard; switching to another running table with unsaved edits closes `TableGridModal` before opening `ConfirmModal` (no dual-dialog overlap).
     - Proforma `"Save Tab & Print Proforma"` with unapproved discount opens `OwnerPinModal`, saves with Owner PIN, closes PIN modal, and calls `printProforma`.
     - Merging `T1` (with unsaved qty delta matching a line in `T2`) updates `T2`'s line qty in place without creating a duplicate row.
     - Cancelling last printed KOT item while cart also holds an unsaved new item keeps the unsaved item and `selectedTable` intact.
2. **Typecheck, Test & Build Commands:**
   - `npx tsc -p packages/shared/tsconfig.json --noEmit`
   - `npx tsc -p apps/pos/tsconfig.json --noEmit`
   - `npx tsc -p apps/relay/tsconfig.json --noEmit`
   - `npx tsc -p apps/mcp/tsconfig.json --noEmit`
   - `npm test` (via Electron Node runtime for `@retro/pos` & `@retro/mcp` on Windows)
   - `npm --workspace=@retro/pos run build`
