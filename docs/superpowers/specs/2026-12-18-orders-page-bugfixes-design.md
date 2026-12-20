# Orders Page Bugfixes Design (`v0.1.7`)

> **Superseded PIN rule (`v0.1.8+`):** Staff and Owner PINs are now strictly 4 ASCII digits (`0–9`) only across all UI inputs, backend auth, and MCP schemas.

**Date:** 2026-12-18  
**Target Area:** Orders & Reprints Page (`apps/pos/src/renderer/components/OrdersHistory.tsx`) and its connected backend, IPC, printing, and error-humanization paths  
**Scope:** Fix all **6 Major** and **14 Minor** (`20` total) Orders-page bugs identified during the 2026-12-18 step-by-step audit of `d:/retro2` (`v0.1.6`).

---

## 1. Problem Statement & Motivation

Although `v0.1.4–v0.1.6` resolved earlier `v0.1.3` issues (Cash Tendered/Change display, `500` notice heuristic, Void PIN keypad, and thermal local timestamps), a line-by-line audit of `apps/pos/src/renderer/components/OrdersHistory.tsx` and its supporting main-process services revealed **20 remaining defects** (**6 Major**, **14 Minor**) across filtering, order detail inspection, thermal reprints, Void/Credit Note PIN authorization, WhatsApp outbox retries, error recovery, and keyboard accessibility.

Counter staff and owners rely on the Orders page to verify kitchen KOTs, reprint bills/KOTs/Credit Notes, void mistake bills without accidentally locking out the Owner PIN, and monitor/retry WhatsApp receipt delivery. Fixing all 20 defects at their root causes eliminates silent failures, misleading error states, and accidental PIN lockouts.

---

## 2. Goals & Non-Goals

### Goals
- Fix all **6 Major** and **14 Minor** verified Orders-page bugs across:
  - `apps/pos/src/renderer/components/OrdersHistory.tsx`
  - `apps/pos/src/renderer/utils/posUi.tsx`
  - `apps/pos/src/shared/posApi.ts`
  - `apps/pos/src/preload/index.ts`
  - `apps/pos/src/main/ipc/handlers.ts`
  - `apps/pos/src/main/services/whatsappService.ts`
  - `apps/pos/src/main/printing/escposFormatter.ts`
- Keep all existing IPC contracts backward-compatible for callers and update all test `mockApi` stubs and unit/UI tests (`apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`, `ownerViews.test.tsx`, `batch3Ui.test.tsx`, `posUi.test.tsx`, and `apps/pos/src/main/__tests__/printing.test.ts`, `whatsappOutbox.test.ts`, `db.test.ts`).
- Enforce minimal diffs: reuse existing helpers (`countRecentOrders` in `apps/pos/src/main/services/posQueryService.ts`, `humanizePosError` in `apps/pos/src/renderer/utils/posUi.tsx`, the `isDuplicate` option pattern from `FormatBillOptions`/`FormatKotOptions` in `apps/pos/src/main/printing/escposFormatter.ts`, and local `formatSignedRoundOff`-style formatting from `apps/pos/src/renderer/components/PosBilling.tsx:166-169`).

### Non-Goals & Guardrails
- **No net-new features outside bug resolution:** Do not add cross-tab `"Resume in Billing"` navigation from `OrdersHistory` to `PosBilling`, custom date-range pickers, or batch multi-order void/reprint.
- **No unrelated workspace edits:** Do not modify `Billing`, `Inventory`, `Reports`, `Settings`, `apps/relay`, or `apps/mcp` in this pass, except shared `humanizePosError` entries in `apps/pos/src/renderer/utils/posUi.tsx`.
- **Preserve backward compatibility & PIN safety:** Do not alter `PosApi.listRecentOrders` (`OrderHistoryEntry[]`), and do not allow `< 4` digit or non-numeric Void PIN typos to reach backend `verifyOwnerPin` and consume the 8-attempt / 30-second Owner PIN lockout quota.

---

## 3. Alternatives Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Approach A: Minimal Full-Stack Orders Fix** | Fix `apps/pos/src/renderer/components/OrdersHistory.tsx` and `apps/pos/src/renderer/utils/posUi.tsx` alongside the exact backend/IPC/print touchpoints (`orders:countRecent` IPC, `retryOutboxItem` settled-only guard, `formatCreditNoteEscPos` `isDuplicate` option). | Requires updating `posApi.ts`, `preload/index.ts`, `handlers.ts`, and test `mockApi` stubs, but resolves every root cause cleanly in both UI and main process. | **Selected** |
| **Approach B: UI-Only Patch** | Edit only `apps/pos/src/renderer/components/OrdersHistory.tsx` and `apps/pos/src/renderer/utils/posUi.tsx`. | Smaller diff, but `countRecentOrders` stays unused (false `500+` at exact 500 orders), `reprintCreditNote` still lacks `*** DUPLICATE ***`, and `retryOutboxItem` still resets `VOIDED`/`CANCELLED` outbox rows via IPC/MCP. | **Rejected** — leaves backend and print invariants broken. |
| **Approach C: Full Orders Workflow Redesign** | Rewrite `OrdersHistory` with cross-tab `"Resume in Billing"`, custom date ranges, and persistent IPC push events for the WhatsApp worker. | Adds unrequested features and cross-component coupling across `App.tsx` and `PosBilling.tsx`, increasing regression risk. | **Rejected** — exceeds bugfix scope and violates YAGNI. |

---

## 4. Risks & Mitigations

1. **IPC Sync & Existing Test Mocks:** Adding `countRecentOrders` to `PosApi` (`apps/pos/src/shared/posApi.ts`) requires matching updates in `apps/pos/src/main/ipc/handlers.ts`, `apps/pos/src/preload/index.ts`, and `mockApi` in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`, `ownerViews.test.tsx`, and `batch3Ui.test.tsx`. Notably, `batch3Ui.test.tsx:310-319` mocks `listRecentOrders` returning 500 items and asserts `/latest 500 shown/i`.
   - *Mitigation:* Keep `orders:listRecent` unchanged (`limit: 500`), add `orders:countRecent` as a dedicated channel, update all 3 `mockApi` files, and update `batch3Ui.test.tsx:312` to mock `countRecentOrders: vi.fn(async () => 550)` while adding a new assertion for exact `500` rows.
2. **SQLite / `better-sqlite3` ABI on Windows:** Vitest runs against Electron's Node ABI (`ELECTRON_RUN_AS_NODE=1`) or a rebuilt native addon.
   - *Mitigation:* Verify with `tsc --noEmit` across all 4 `tsconfig.json` files and run Vitest via the repo's documented Windows test workflow.
3. **Owner PIN Lockout Integrity:** Client-side `4–8` digit PIN validation in the Void modal could drift from backend PIN rules or weaken brute-force protection if backend checks were relaxed.
   - *Mitigation:* Keep backend `verifyOwnerPin` before `db.transaction()` completely intact (persisting the 8-attempt / 30s `PIN_RATE_LIMITED` lockout across failures); client validation only blocks empty, non-digit, or `< 4` digit submits before IPC dispatch.
4. **Bounded WhatsApp Polling Timeout & Side Effects:** Outbound relay HTTP calls use a 15-second timeout (`apps/pos/src/main/services/whatsappService.ts:133`), and polling via `loadOrders` would flash the loading spinner, wipe unrelated error banners, and reset counters if keyed on the `selectedOrder` object reference.
   - *Mitigation:* Key polling on `(watchingWaOrderId, selectedOrderId, businessDate, activeStatus)` (never the `selectedOrder` object reference) and explicitly clear `watchingWaOrderId` on search query/filter/selection changes; run silent `window.posApi.listRecentOrders` refreshes (guarded by a separate `silentPollReqIdRef` so user-triggered `loadOrders` always wins, without calling `setLoading(true)` or touching `errorState`), bound to **6 checks × 2.5s** (`15s` total), and cancel immediately on `SENT`/`FAILED`/`SKIPPED` or unmount.

---

## 5. Proposed Architecture & Detailed Bug Fixes

### 5.0 Architecture & Data-Flow Overview

```text
OrdersHistory.tsx (Renderer)
  ├─ Filter / Load ──▶ PosApi.listRecentOrders + PosApi.countRecentOrders
  │                      └─▶ preload/index.ts ─▶ handlers.ts ─▶ posQueryService.ts
  ├─ Reprints ───────▶ PosApi.reprintBill / reprintKot / reprintCreditNote
  │                      └─▶ handlers.ts ─▶ escposFormatter.ts ({ isDuplicate: true }) ─▶ PrintQueue
  ├─ Void & CN ──────▶ PosApi.voidOrderWithCreditNote ─▶ orderService.ts
  ├─ Retry WA ───────▶ PosApi.retryWhatsappReceipt ─▶ handlers.ts ─▶ whatsappService.ts
  └─ Error Mapping ──▶ humanizePosError (apps/pos/src/renderer/utils/posUi.tsx)
```

#### Audit Traceability Matrix (6 Major + 14 Minor = 20 Bugs -> `[O-01]`–`[O-16]`)

| Audited Issue (Severity) | Spec Item | Target Files |
| :--- | :--- | :--- |
| Missing KOT history in Order Detail (**Major**) | `[O-05]` | `OrdersHistory.tsx` |
| Void Modal PIN lacks digit/4–8 validation, clear on error, & loading disable (**Major**) | `[O-08]` | `OrdersHistory.tsx` |
| `Retry WA` active on `VOIDED` orders (**Major**) | `[O-11]` | `OrdersHistory.tsx`, `whatsappService.ts`, `posUi.tsx` |
| Error banner `Retry` always calls `loadOrders()` (**Major**) | `[O-13]` | `OrdersHistory.tsx` |
| `Escape` dismisses Void Modal / Detail behind Help or App Drawer (**Major**) | `[O-15]` | `OrdersHistory.tsx` |
| Active status tab `#FFFFFF` on `#D98A1F` contrast fail (**Major**) | `[O-16]` | `OrdersHistory.tsx` |
| Missing `CANCELLED` status filter tab & detail label (**Minor**) | `[O-01]` | `OrdersHistory.tsx` |
| `500+` notice uses `=== 500` heuristic (`countRecentOrders` unused) (**Minor**) | `[O-02]` | `OrdersHistory.tsx`, `posApi.ts`, `preload/index.ts`, `handlers.ts` |
| `handleRetryWhatsapp` & `handleVoidSubmit` reload with stale `query` (**Minor**) | `[O-03]` | `OrdersHistory.tsx` |
| `clearFilters` does not reset `showAll` (**Minor**) | `[O-03]` | `OrdersHistory.tsx` |
| Load failure shows both error banner & `"No orders recorded yet."` / stale rows (**Minor**) | `[O-04]` | `OrdersHistory.tsx` |
| `Taxable Value` shown on Sec 9(5) orders & positive Round-Off omits `+` (**Minor**) | `[O-06]` | `OrdersHistory.tsx` |
| Hardcoded `UI_CURRENCY = '₹'`, missing `break-words`, & empty `OPEN` Takeaway footer (**Minor**) | `[O-07]` | `OrdersHistory.tsx` |
| Void PIN keypad focus causes `Enter` to re-click digit (**Minor**) | `[O-08]` | `OrdersHistory.tsx` |
| Void Modal lacks `Tab` focus trap & focus restoration (**Minor**) | `[O-09]` | `OrdersHistory.tsx` |
| `reprintCreditNote` omits `*** DUPLICATE ***` (**Minor**) | `[O-10]` | `escposFormatter.ts`, `handlers.ts` |
| WhatsApp stays stale on `PENDING`, hides retry/sent metadata, `last_error` overflow (**Minor**) | `[O-12]` | `OrdersHistory.tsx` |
| `humanizePosError` misses Void/Outbox/Reprint `: <id>` codes (**Minor**) | `[O-14]` | `posUi.tsx` |
| Table rows lack `focus-visible` & `aria-current` (**Minor**) | `[O-16]` | `OrdersHistory.tsx` |
| Missing `transition` / `active:translate-y-[1px]` button feedback (**Minor**) | `[O-16]` | `OrdersHistory.tsx` |

---

### 5.1 Filtering, Pagination & Accurate `500+` Cap

- **`[O-01]` `CANCELLED` Filter Tab & Timestamp Label (`apps/pos/src/renderer/components/OrdersHistory.tsx:13-20, 594-603, 686`):**
  - Extend `type StatusFilterTab` (`line 13`) to `'ALL' | 'OPEN' | 'SETTLED' | 'VOIDED' | 'CANCELLED'`.
  - Add `{ id: 'CANCELLED', label: 'Cancelled', status: 'CANCELLED' }` to `STATUS_TABS` and `'No cancelled orders found.'` to the empty-state branch.
  - Update the closed timestamp label at `OrdersHistory.tsx:686` so `selectedOrder.status === 'VOIDED'` renders `'Voided / Closed'`, `selectedOrder.status === 'CANCELLED'` renders `'Cancelled / Closed'`, and others render `'Settled'`.

- **`[O-02]` Accurate `500` Cap via `orders:countRecent` (`apps/pos/src/shared/posApi.ts`, `apps/pos/src/preload/index.ts`, `apps/pos/src/main/ipc/handlers.ts`, `OrdersHistory.tsx:121-146, 426-432`):**
  - Add exact method signature to `PosApi` (`apps/pos/src/shared/posApi.ts`):
    ```ts
    countRecentOrders(options?: {
      businessDate?: string;
      query?: string;
      status?: OrderStatus;
    }): Promise<number>;
    ```
  - Register `'orders:countRecent'` in `REGISTERED_CHANNELS` and `ipcMain.handle` (`apps/pos/src/main/ipc/handlers.ts`), delegating to `countRecentOrders(db, opts)` (`apps/pos/src/main/services/posQueryService.ts:898-912`), and expose it in `apps/pos/src/preload/index.ts`.
  - In `OrdersHistory.tsx:loadOrders`, invoke `window.posApi.listRecentOrders({ ..., limit: 500 })` and `window.posApi.countRecentOrders({ businessDate, query, status })` via `Promise.all` guarded by `requestIdRef`.
  - Compute `const safeTotal = Math.max(list.length, typeof total === 'number' ? total : list.length);` and `const isTruncated = safeTotal > list.length;`.
  - Render `Showing ${displayedOrders.length} of ${safeTotal} orders` (no `+` suffix since `safeTotal` is exact) when `safeTotal > ORDERS_PAGE_SIZE`, and append `' (latest 500 shown — refine search or date to see older)'` **only** when `isTruncated` is true.
  - Update `batch3Ui.test.tsx:312` to mock `countRecentOrders: vi.fn(async () => 550)` and add an exact-`500` test verifying the truncation notice does not appear.

- **`[O-03]` Stale `query` Reloads & `showAll` Reset (`OrdersHistory.tsx:173-195, 294, 332`):**
  - Use `loadOrders(queryRef.current)` in `handleRefresh`, `handleRetryWhatsapp`, and `handleVoidSubmit`.
  - Call `setShowAll(false)` inside `clearFilters()`.

- **`[O-04]` Load-Failure Empty & Stale State (`OrdersHistory.tsx:121-146, 587-618`):**
  - In `loadOrders` `catch`, call `setOrders([])` and `setTotalMatchingOrders(0)` so stale rows from a prior tab/filter never render beneath a failed reload's error banner.
  - Suppress the `"No orders..."` empty-state row whenever `errorState !== null` (`displayedOrders.length === 0 && !loading && !errorState`), letting the top `role="alert"` banner stand alone.

---

### 5.2 Order Detail Panel & Slip Breakdown

- **`[O-05]` KOT History Section (`OrdersHistory.tsx:660-863`):**
  - Render a **KOT History** section inside the Detail Panel body:
    - When `selectedOrder.kots.length === 0`, show a muted note `"No KOTs printed"` (applicable to any order without persisted KOT rows, e.g., held Takeaway orders saved with `skipKot: true`; `Order` has no persisted `skip_kot` field, so UI checks `selectedOrder.kots.length === 0`).
    - When `selectedOrder.kots.length > 0`, render each `Kot` in `selectedOrder.kots` using the exact `KotItemPayload` schema (`apps/pos/src/main/services/orderService.ts:507-519, 992-1007` and `apps/pos/src/main/printing/escposFormatter.ts:69-85`):
      - Header: `KOT #${kot.kot_number_daily}` (`ORDER`) or `CANCEL #${kot.kot_number_daily}` (`CANCEL`, styled in `#C62828` accent), plus `formatDateTime(kot.printed_at)`.
      - Parsed `kot.items_json` (`JSON.parse` inside `try/catch`, guarded by `Array.isArray(parsed) ? parsed : []` matching `parseKotItems` in `escposFormatter.ts:648-655`):
        - Quantity label: `kot.kot_type === 'CANCEL' ? \`CANCEL ${item.cancelledQty ?? item.qty ?? 1}×\` : \`${item.qty ?? 1}×\``
        - Name: `item.itemNameSnapshot`
        - Add-ons (`item.addons ?? []`): `+ ${addon.qtyPerItem > 1 ? \`${addon.qtyPerItem}× \` : ''}${addon.name}`
        - Notes: `item.notes` when present.
      - Cancel Reason: `kot.cancel_reason` when `kot.kot_type === 'CANCEL' && kot.cancel_reason`.

- **`[O-06]` Sec 9(5) Taxable Row & Signed Round-Off (`OrdersHistory.tsx:789-813`):**
  - Hide the `Taxable Value` row when `selectedOrder.gst_liability === 'AGGREGATOR_SEC_9_5'`.
  - Format positive `selectedOrder.round_off_paise > 0` with a leading `'+'` (e.g., `+₹0.40`, matching `formatSignedRoundOff` in `PosBilling.tsx:166-169`).

- **`[O-07]` `currencySymbol` Prop, Text Wrapping & Empty Footer (`OrdersHistory.tsx:22, 84, 663-933`):**
  - Use `const currency = currencySymbol || '₹';` instead of ignoring `_currencySymbol`.
  - Add `gap-3` on customer row (`663`) and `min-w-0 break-words` on customer value, item name, add-on names, kitchen notes, KOT `cancel_reason`, and Credit Note reason.
  - Render the Panel Actions footer (`866-933`) only when `hasPanelActions` is true (at least one of: `Boolean(selectedOrder.invoice_number)`, `selectedOrder.kots.length > 0`, `selectedOrder.status === 'VOIDED' && selectedOrder.creditNote`, `selectedOrder.status === 'SETTLED' && selectedOrder.whatsappOutbox?.status === 'FAILED'`, or `selectedOrder.status === 'SETTLED'`). Add `max-h-36 overflow-y-auto` on the footer for orders with many KOTs.

---

### 5.3 Void Modal & Reprint Fixes

- **`[O-08]` Void Modal Owner PIN Validation, Clearing, Disable & Keypad `Enter` (`OrdersHistory.tsx:303-338, 971-1043`):**
  - Sanitize typed/pasted `#void-owner-pin` input via `e.target.value.replace(/\D/g, '').slice(0, 8)` with `maxLength={8}`.
  - Validate in `handleVoidSubmit`:
    - Empty PIN (`!trimmedPin`) -> `'Owner PIN is required.'`
    - Length `< 4` (`trimmedPin.length < 4`) -> `'Owner PIN must be 4 to 8 digits.'` (does not call IPC).
  - Clear `voidError` whenever `voidReason`, `voidOwnerPin`, or keypad buttons change.
  - Clear `setVoidOwnerPin('')` inside `handleVoidSubmit`'s `catch` block on failure.
  - Add `disabled={voiding}` to `#void-reason`, the `Restore stock` checkbox, and `#void-owner-pin`.
  - Prevent keypad mouse clicks from stealing focus (`onMouseDown={(e) => e.preventDefault()}`), and on digit `0–9` buttons intercept `Enter` to submit the form while preserving native `Enter` activation on `Clear` and `Backspace ⌫`.

- **`[O-09]` Void Modal Focus Trap & Safe Focus Restoration (`OrdersHistory.tsx:939-1074`):**
  - Attach `voidDialogRef` (`tabIndex={-1}`) to the Void `[role="dialog"]` element and save `previousFocusRef.current = document.activeElement as HTMLElement | null` before opening.
  - On `Tab` / `Shift+Tab` inside `voidTarget`, query enabled focusables inside `voidDialogRef.current`:
    - If `focusables.length === 0` (e.g., while `voiding === true` disables all controls), call `e.preventDefault()` and keep focus on `voidDialogRef.current`.
    - Otherwise wrap focus cleanly between first and last focusable elements.
  - When `voidTarget` closes (after `await loadOrders(queryRef.current)` completes on successful void, or immediately on cancel), restore focus to `previousFocusRef.current` if `previousFocusRef.current?.isConnected`; otherwise fall back to `detailCloseBtnRef.current` or `rootRef.current`.

- **`[O-10]` Credit Note Reprint `*** DUPLICATE ***` (`apps/pos/src/main/printing/escposFormatter.ts:733-747`, `apps/pos/src/main/ipc/handlers.ts:568-582`):**
  - Add `options: { isDuplicate?: boolean } = {}` parameter to `formatCreditNoteEscPos`.
  - When `options.isDuplicate` is true, emit `b.bold(true).centerWrapped('*** DUPLICATE ***').bold(false);` **above** `b.bold(true).centerWrapped('*** CREDIT NOTE ***').bold(false);` (matching `formatCustomerBillEscPos` at `escposFormatter.ts:555-583` and `formatKotEscPos` at `674-684`).
  - Pass `{ isDuplicate: true }` in `handlers.ts:576-580` (`print:reprintCreditNote`), leaving initial void-time Credit Note printing non-duplicate.

---

### 5.4 WhatsApp Outbox & Error Recovery

- **`[O-11]` Block `Retry WA` on Non-Settled / Aggregator Orders (`OrdersHistory.tsx:911`, `apps/pos/src/main/services/whatsappService.ts:18-40`):**
  - In `OrdersHistory.tsx`, render `Retry WA` only when `selectedOrder.status === 'SETTLED' && selectedOrder.whatsappOutbox?.status === 'FAILED'`.
  - In `whatsappService.ts:retryOutboxItem`, check `existing.status === 'SKIPPED'` (`throw new Error('OUTBOX_NOT_APPLICABLE')`), then look up the parent order (`SELECT status, gst_liability FROM orders WHERE id = ?`):
    - If `!order || order.status === 'VOIDED'`, throw `new Error('OUTBOX_ORDER_VOIDED')`.
    - If `order.status !== 'SETTLED' || order.gst_liability === 'AGGREGATOR_SEC_9_5'`, throw `new Error('OUTBOX_NOT_APPLICABLE')`.

- **`[O-12]` WhatsApp Outbox Metadata, `break-words` & Silent Bounded Post-Retry Refresh (`OrdersHistory.tsx:285-301, 696-718`):**
  - Define local `const MAX_WA_RETRY_ATTEMPTS = 10;` in `OrdersHistory.tsx` (matching `whatsappService.ts:9`).
  - Display `Attempts: ${outbox.retry_count}/${MAX_WA_RETRY_ATTEMPTS}`, `Next retry: ${formatDateTime(outbox.next_retry_at)}` when `outbox.status === 'PENDING' && outbox.next_retry_at`, and `Sent: ${formatDateTime(outbox.sent_at)}` when `outbox.status === 'SENT' && outbox.sent_at`.
  - Add `break-words` on `Error: {outbox.last_error}`.
  - After `handleRetryWhatsapp` succeeds for `selectedOrderId`, set `watchingWaOrderId` state to `selectedOrderId`. Clear `watchingWaOrderId` whenever the user selects a different order, switches tabs/filters, or edits search query. A `useEffect` keyed on `(watchingWaOrderId, selectedOrderId, businessDate, activeStatus)` schedules up to **6 silent refreshes spaced 2.5s apart** (`15s` window): each tick calls silent `window.posApi.listRecentOrders({ businessDate, query: queryRef.current.trim() || undefined, status: activeStatus, limit: 500 })` (updating `orders` in place only if no newer `requestIdRef` load has started, **without** calling `setLoading(true)` or touching `errorState`, and ignoring transient poll failures) and clears `watchingWaOrderId` once the order's `whatsappOutbox.status` leaves `'PENDING' | 'PROCESSING'` or on unmount.

- **`[O-13]` Context-Aware Error Banner `Retry` & Dismiss (`OrdersHistory.tsx:234-301, 469-483`):**
  - Replace `error: string | null` with `errorState: { message: string; retryAction?: () => void } | null`.
  - `loadOrders` failures set `retryAction: () => void loadOrders(queryRef.current)`.
  - `runPrintJob` and `handleRetryWhatsapp` failures set `retryAction` to re-invoke that exact print or WhatsApp retry action.
  - Render `Retry` only when `errorState.retryAction` is defined, alongside a Dismiss (`X`) button to clear `errorState`.

---

### 5.5 Accessibility, Contrast, Escape Layering & Error Humanization

- **`[O-14]` Error Humanization (`apps/pos/src/renderer/utils/posUi.tsx:4-61`):**
  - Add explicit entries to `KNOWN_ERROR_MESSAGES`:
    - `['ORDER_NOT_FOUND', 'Order record could not be found. Refresh orders and try again.']`
    - `['OUTBOX_NOT_FOUND', 'WhatsApp receipt record could not be found.']`
    - `['KOT_NOT_FOUND', 'Kitchen ticket (KOT) could not be found for this order.']`
    - `['CREDIT_NOTE_NOT_FOUND', 'Credit Note could not be found for this order.']`
    - `['ORDER_NOT_SETTLED', 'Only settled orders can be voided with a Credit Note.']`
    - `['ORDER_NOT_INVOICED', 'This order does not have a finalized invoice to reprint.']`
    - `['OUTBOX_ALREADY_SENT', 'This WhatsApp receipt has already been sent.']`
    - `['OUTBOX_PROCESSING', 'This WhatsApp receipt is currently being sent. Please wait a moment.']`
    - `['OUTBOX_ORDER_VOIDED', 'Cannot retry WhatsApp receipt for a voided order.']`
    - `['OUTBOX_NOT_APPLICABLE', 'WhatsApp receipt is not applicable for this order.']`
    - `['VOID_REASON_REQUIRED', 'Please enter a reason before voiding this invoice.']`
    - `['CANCEL_REASON_REQUIRED', 'Please enter a reason before cancelling a KOT item.']`
    - `['MENU_ITEM_UNAVAILABLE', 'One or more items in this order are currently sold out or unavailable.']`
    - `['TABLE_ALREADY_OCCUPIED', 'That table already has an active running order.']`
  - Update the unmapped fallback regex at `posUi.tsx:57` to `/^[A-Z][A-Z0-9_]{2,}$|^[A-Z0-9]+_[A-Z0-9_]+(?::\s*.+)?$/` so unknown underscore error codes with `: <details>` are hidden while normal prose like `UPI: ...` is preserved.

- **`[O-15]` `Escape` Overlay Isolation (`OrdersHistory.tsx:216-232`):**
  - Attach `rootRef` to `OrdersHistory`'s outer container.
  - Inside `OrdersHistory`'s `window` `keydown` handler: ignore `Escape` if `e.defaultPrevented`, or if any `[role="dialog"]` exists in `document` outside `rootRef.current` (`Array.from(document.querySelectorAll('[role="dialog"]')).some((el) => !rootRef.current?.contains(el))`).
  - When `OrdersHistory` closes `voidTarget` or `selectedOrderId`, call `e.preventDefault(); e.stopImmediatePropagation();`.

- **`[O-16]` Contrast, Focus Rings & Button Feedback (`OrdersHistory.tsx:376-464, 505-520, 606-612, 1007-1041`):**
  - Change active status tab text from `text-[#FFFFFF]` to `text-[#2B1E16]` on `bg-[#D98A1F]` (~5.4:1 contrast, matching `App.tsx:441` and `MenuCatalogPane.tsx:467`).
  - Replace invalid `aria-selected` on `<tr>` with `aria-current={isSelected ? 'true' : undefined}` and add `focus-visible:outline-2 focus-visible:outline-[#D98A1F] focus-visible:outline-offset-[-2px]`.
  - Add consistent `transition active:translate-y-[1px]` to `Clear Date`, `Prev`, `Next`, `Show All`, `Clear filters` (`606-612`), and Void PIN keypad buttons.

---

## 6. What Is Left to the Builder

- Exact JSX layout and spacing of the KOT History cards inside `OrdersHistory.tsx` Detail Panel body (keeping existing Warm Retro palette `#FBF6EE` / `#E3D7C5` / `#2B1E16` / `#6E5A4B`).
- Whether to extract the `Void` modal's `Tab` focus trap into a small file-local helper inside `OrdersHistory.tsx`.
- Exact assertion phrasing in the updated and new test cases.

---

## 7. Implementation Phases & Verification Plan

### Phased Execution
1. **Phase 1 — Backend, Printing, IPC & Error Mapping (`[O-02]`, `[O-10]`, `[O-11]`, `[O-14]`):** `whatsappService.ts` (`retryOutboxItem` settled-only guard), `escposFormatter.ts` + `handlers.ts` (`formatCreditNoteEscPos` `isDuplicate`), `posApi.ts` + `preload/index.ts` + `handlers.ts` (`orders:countRecent`), `posUi.tsx` (`KNOWN_ERROR_MESSAGES` + regex).
2. **Phase 2 — Orders Page UI (`OrdersHistory.tsx`, `[O-01]`–`[O-09]`, `[O-11]`–`[O-13]`, `[O-15]`–`[O-16]`):** Filters/cap (`[O-01]`–`[O-04]`), Detail Panel (`[O-05]`–`[O-07]`), Void Modal (`[O-08]`–`[O-09]`), WhatsApp & Error Recovery (`[O-11]`–`[O-13]`), Contrast/Focus/`Escape` (`[O-15]`–`[O-16]`).
3. **Phase 3 — Tests & Full Verification:** Update `mockApi` stubs (`keyboardBilling.test.tsx`, `ownerViews.test.tsx`, `batch3Ui.test.tsx`), add unit/UI regression tests (`posUi.test.tsx`, `printing.test.ts`, `whatsappOutbox.test.ts`, `db.test.ts`, `ownerViews.test.tsx`, `batch3Ui.test.tsx`), and verify all checks.

### Verification Criteria
- `npx tsc -p packages/shared/tsconfig.json --noEmit` — 0 errors
- `npx tsc -p apps/pos/tsconfig.json --noEmit` — 0 errors
- `npx tsc -p apps/mcp/tsconfig.json --noEmit` — 0 errors
- `npx tsc -p apps/relay/tsconfig.json --noEmit` — 0 errors
- All `@retro/shared`, `@retro/pos`, `@retro/relay`, and `@retro/mcp` Vitest suites pass with dedicated coverage for:
  - Exact `500` vs `501+` order count notice
  - `CANCELLED` status tab and `'Cancelled / Closed'` timestamp label
  - KOT History rendering for both `ORDER` (`qty`) and `CANCEL` (`cancelledQty` + `cancel_reason`) KOTs
  - Void PIN digit/4–8 validation, clear-on-error, loading disable, keypad `Enter`, `Tab` focus trap, and `isConnected` focus restoration
  - `Retry WA` hidden on `VOIDED`/`CANCELLED` orders, backend `OUTBOX_ORDER_VOIDED`/`OUTBOX_NOT_APPLICABLE`, and silent bounded polling
  - `*** DUPLICATE ***` above `*** CREDIT NOTE ***` on Credit Note reprints
  - Error-banner `Retry` action fidelity, `Escape` isolation behind `[role="dialog"]`, and `humanizePosError` `: <id>` mapping
