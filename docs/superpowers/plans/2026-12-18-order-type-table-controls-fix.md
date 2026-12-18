# Order Type & Table Controls (Top Right — 5 Tools) Fix Plan (Rev 2)

**Goal:** Fix all pointer-interception, pickup-code truncation, empty-table clearing, unload-wording, and aggregator channel-switch issues uncovered across the 250-iteration (5 × 50) Playwright test sweep on Section 2 (Tools #6–#10).

**Scope:** Renderer-only fix (`apps/pos/src/renderer/App.tsx`, `apps/pos/src/renderer/components/PosBilling.tsx`, `apps/pos/src/renderer/components/CheckoutModal.tsx`) + Vitest tests (`apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`) + 5 × 50 Playwright Electron verification. Zero backend or SQLite schema changes required.

---

## Implementation Tasks

### Task 1: Relocate Toasts Away From Billing Controls (`apps/pos/src/renderer/App.tsx`)
1. Move the toast container (`App.tsx:574`) from `fixed top-16 right-4 z-40` to `fixed bottom-4 left-4 z-40 flex flex-col gap-2 w-80 max-w-sm max-w-[calc(100vw-2rem)] pointer-events-none`, and raise the navigation drawer overlay (`App.tsx:399`) from `z-40` to `z-[45]` so open drawers always layer cleanly above toasts.
2. Replace `pointer-events-auto` with `pointer-events-none` on passive `[role="status"]` toasts (`App.tsx:578`, 4s auto-hide, never blocks clicks underneath), while keeping `pointer-events-auto` on interactive `[role="alert"]` failed-print toasts and overflow dismiss bars.

### Task 2: Swiggy / Zomato Pickup Code Paste, Switch Persistence, & Packaging Polish (`PosBilling.tsx`, `CheckoutModal.tsx`)
1. Remove `maxLength={4}` from `<input id="agg-rider-code">` (`PosBilling.tsx:1436`) and `<input id="checkout-rider-code">` (`CheckoutModal.tsx:807`), relying on `.replace(/\D/g, '').slice(0, 4)` in `onChange` so pasted prefixed/spaced codes (`" 48!2@9 "`, `"#4829"`, `"0a4b2c9"`) extract up to 4 digits cleanly.
2. In `PosBilling.tsx:468-503` (`switchChannel`):
   - Compute `const nextIsAggregator = nextChannel === 'SWIGGY' || nextChannel === 'ZOMATO';`, `const stayBothAggregators = isAggregator && nextIsAggregator;`, and `const clearedActiveOrder = Boolean(activeOpenOrder && activeOpenOrder.channel !== nextChannel);`.
   - Inside `applyChannelSwitch`: clear `riderCode` and `aggregatorPackagingRupees` only when `!stayBothAggregators || clearedActiveOrder`, so `Swiggy` <-> `Zomato` switches keep typed Pickup Code & Packaging while switching to/from `Dine-In`/`Takeaway` (or clearing a loaded order) resets them cleanly.
3. Normalize packaging inputs in `PosBilling.tsx:194-204` (`sanitizeDecimalRupees`) and `CheckoutModal.tsx:46-56` (`sanitizeNonNegativeRupees`):
   - After `.replace(/[^0-9.]/g, '')` and decimal slicing, strip leading zeroes before digits (`replace(/^0+(?=\d)/, '')` on whole-number `cleaned` or `intPart`) so typing `15` after `0` produces `"15"` (while preserving `"0"`, `"0.5"`, and `"00"` -> `"0"`).
   - Normalize partial decimal forms on `onBlur` for `#agg-packaging` and `#checkout-packaging` via a shared normalization step (`""`, `"."`, `"0."` -> `"0"`, `".5"` -> `"0.5"`, `"15."` -> `"15"`).
4. Add subtle `#agg-rider-code` missing-code guidance when `cart.length > 0 && !isValidRiderCode`:
   - Render a small inline hint (`(4 digits)`) beside the `4-Digit Pickup Code` label in `#C62828` (when partial) or `#9A5B0A` (when empty with cart items).
   - Keep `border-[#C62828]` highest precedence when `riderCode && !isValidRiderCode`, use `border-[#D98A1F]` when `cart.length > 0 && !riderCode`, and neutral `border-[#E3D7C5]` otherwise.

### Task 3: Fix `Held (N)` Toggle Layering, Empty-Table Clear, Unload Copy, & Pill Polish (`PosBilling.tsx`)
1. Add `relative z-40` to the `Held (N)` button (`PosBilling.tsx:1304`) when `heldPopoverOpen` is true so clicking `Held (N)` sits above the `fixed inset-0 z-30` backdrop and toggles the popover closed in one click.
2. Update `Clear` button visibility (`PosBilling.tsx:1330`) to `{(cart.length > 0 || activeOpenOrder !== null || (channel === 'DINE_IN' && selectedTable !== null)) && (` so an accidentally selected free table (`Dine-In • T1`) with an empty cart can be reset back to `Dine-In • Select Table` in 1 click.
3. Update `Clear` confirmation handling (`PosBilling.tsx:261-268, 1335-1347, 2080-2093`):
   - Add `danger?: boolean;` to `pendingConfirm` state and pass `danger={pendingConfirm?.danger ?? true}` to `<ConfirmModal>`.
   - Branch on `if (activeOpenOrder !== null)` **before** `if (cart.length > 0)` so unloading any loaded Running Table / Held Takeaway order (even if all unprinted items were removed to `cart.length === 0`) always shows non-destructive confirmation (`danger: false`):
     - `activeLabel`: ``activeOpenOrder.table_number ?? (activeOpenOrder.daily_token ? `Token #${activeOpenOrder.daily_token}` : `Order #${activeOpenOrder.id}`)``
     - `title`: `` `Unload ${activeLabel} from screen?` ``
     - `message`: ``activeOrderUnsavedEdits ? `Clear the billing screen and discard unsaved edits? Your saved items remain open on ${activeLabel}.` : `Clear the billing screen? Your held items remain safely open on ${activeLabel}.` ``
     - `confirmLabel`: `'Unload Screen'`, `cancelLabel`: `'Keep Working'`
   - When `activeOpenOrder === null && cart.length > 0`: keep existing `"Clear current bill?"` / `"Clear all items from the current bill?"` / `"Clear Bill"` / `"Keep Items"` / `danger: true`.
   - Otherwise (`cart.length === 0 && activeOpenOrder === null`): call `clearOrderState()` immediately.
4. Polish `Dine-In` channel pill (`PosBilling.tsx:1252-1270`):
   - Apply `px-1.5 gap-1` on the `<button>` when `isDineIn && dineInOpenCount >= 10` (vs `px-2 gap-1.5`) so `"Dine-In"` + 2-digit badge fits cleanly at `1024px`.
   - Replace invalid `py-0.2` on the badge `<span>` with `py-0.5 shrink-0`.
   - Fix `aria-label` grammar: `` `${dineInOpenCount} running ${dineInOpenCount === 1 ? 'table' : 'tables'}` ``.

### Task 4: Verification (`keyboardBilling.test.tsx` + Typecheck + Vitest + Build + 5 × 50 Playwright Tests)
1. Add Vitest assertions in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`:
   - `App.tsx` toast wrapper uses `bottom-4 left-4` and `[role="status"]` has `pointer-events-none` (while `[role="alert"]` keeps `pointer-events-auto`).
   - `#agg-rider-code` and `#checkout-rider-code` pass `not.toHaveAttribute('maxLength')` and extract 4 digits from prefixed/spaced input; switching `Swiggy` <-> `Zomato` preserves Pickup Code & Packaging (`Takeaway`/`Dine-In` clears them); `#agg-rider-code` displays `(4 digits)` cue with cart items; `#agg-packaging` and `#checkout-packaging` normalize `"015"` -> `"15"` and blur `"."` / `"0."` -> `"0"`, `".5"` -> `"0.5"`, `"15."` -> `"15"`.
   - Clicking `Held (N)` twice toggles the popover open and closed.
   - `Clear` with `T1` selected & empty cart clears to `Dine-In • Select Table`; `Clear` with running `T1` or held Takeaway (`Token #N` or `Order #N`) loaded shows `"Unload ... from screen?"` (non-danger `bg-[#C85A28]` button) for clean, dirty, and `cart.length === 0` loaded states; running badge uses `"1 running table"` vs `"2 running tables"`.
2. Run exact verification commands from `d:\retro2`:
   - `node node_modules/typescript/bin/tsc -p packages/shared/tsconfig.json --noEmit`
   - `node node_modules/typescript/bin/tsc -p apps/pos/tsconfig.json --noEmit`
   - `node node_modules/typescript/bin/tsc -p apps/mcp/tsconfig.json --noEmit`
   - `node node_modules/typescript/bin/tsc -p apps/relay/tsconfig.json --noEmit`
   - `node node_modules/vitest/vitest.mjs run --root packages/shared` and `node node_modules/vitest/vitest.mjs run --root apps/pos src/renderer/__tests__`
   - `npm --workspace=@retro/pos run build`
   - Re-run all 5 Playwright Electron stress suites (`$env:TEMP\pw-s2-agent1..5-*.js` executed via `NODE_PATH='C:\Users\kirub\.agents\skills\playwright-skill\node_modules' node ...`, 50 iterations each = 250 checks) against rebuilt `d:\retro2\apps\pos\out\main\index.js` (`250/250` pass, `0` failures, `0` page/console errors).
