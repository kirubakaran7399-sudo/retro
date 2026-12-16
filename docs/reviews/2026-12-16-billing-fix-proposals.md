# Billing Flow Root-Cause Audit & Fix Proposals

**Date:** 2026-12-16  
**Baseline Commit:** `4bcc306`  
**Scope:** End-to-end Billing flow across UI (`PosBilling.tsx`, `VariantAddonModal.tsx`, `TableGridModal.tsx`, `CheckoutModal.tsx`, `OwnerPinModal.tsx`, `App.tsx`, `posUi.tsx`) and Backend (`orderService.ts`, `gst.ts`, `handlers.ts`, `escposFormatter.ts`).  
**Status:** Report-only proposal awaiting user approval. No source, test, or config files were modified.

---

## Summary

Core backend billing math (`packages/shared/src/gst.ts`), atomic SQLite transactions (`orderService.ts`), double-submit locks, and Owner PIN enforcement (`handlers.ts`) are in strong shape after `v0.1.4` (`4bcc306`). The audit identified **4 UI Fix Proposals** (2 Major, 2 Minor) and **2 Minor Backend Fix Proposals** (edge-case hygiene), detailed below.

---

## UI Fix Proposals

### UI-1 — Redundant Owner PIN Prompt & Discarded Verification on Line Discounts
- **Severity:** `Major`
- **Location:**
  - `apps/pos/src/renderer/components/VariantAddonModal.tsx:116, 179-180, 223-246, 254, 477-496`
  - `apps/pos/src/renderer/components/PosBilling.tsx:343-349, 1502, 1531-1586`
- **Plain-English Problem:**
  When a cashier adds or edits a line-item discount in the Customize modal, they must enter the Owner PIN and wait for verification. `PosBilling` immediately discards that `ownerPin`, so clicking **Hold** (`F4`) or **Confirm Order** (`F8`) prompts for the Owner PIN a **second time**. Additionally, if `verifyOwnerPin` throws `PIN_RATE_LIMITED` inside `VariantAddonModal`, the modal shows the raw Electron IPC error string (`Error invoking remote method...`) instead of a friendly message, and reducing an already-approved line discount on an open order still triggers an unnecessary Owner PIN prompt.
- **Exact Root Cause:**
  1. `VariantAddonModal.tsx:223-246` calls `window.posApi.verifyOwnerPin` and passes `ownerPin` to `onConfirm`, but `PosBilling.tsx:1531` destructures `({ variant, addons, notes, qty, discountPaise })` and drops `ownerPin` (because `M7` removed plaintext PIN caching in `PosBilling`, and `saveOpenOrder`/`settleOrder` require `ownerPin` at commit time).
  2. `PosBilling.tsx:347` checks `totalDiscountPaise === activeOpenOrder.discount_paise` instead of `<=`, and `VariantAddonModal.tsx:180` checks `discountPaise !== initialDiscountPaise` instead of `>`, whereas backend `resolveDiscountApproval` (`orderService.ts:614`) permits reducing an already-approved discount without re-authorization.
  3. `VariantAddonModal.tsx:240` does not wrap `err` with `humanizePosError`.
- **Proposed Minimal Fix (Ponytail style):**
  Remove the redundant `ownerPin` input and `verifyOwnerPin` call from `VariantAddonModal.tsx` (along with `ownerPin` from `VariantAddonModalConfirmPayload` and `existingDiscountApproved`), so Owner PIN is requested once at commit time (`Hold` `OwnerPinModal` or `CheckoutModal`). In `PosBilling.tsx:347`, change `totalDiscountPaise === activeOpenOrder.discount_paise` to `totalDiscountPaise <= activeOpenOrder.discount_paise`.
- **Risk if Changed:**
  Low. Check `keyboardBilling.test.tsx` / `batch3Ui.test.tsx` in case any test targets `#line-discount-owner-pin` inside `VariantAddonModal` and update it to verify Owner PIN at Hold/Checkout.

---

### UI-2 — "Save Tab & Print Proforma" Silently Fails on Backend Errors
- **Severity:** `Major`
- **Location:**
  - `apps/pos/src/renderer/components/PosBilling.tsx:1731`
  - `apps/pos/src/renderer/components/TableGridModal.tsx:150-170`
- **Plain-English Problem:**
  When a running Dine-In table has unsaved cart edits and the user opens the Table Grid, clicks **Proforma**, and chooses **Save Tab & Print Proforma**, any `saveOpenOrder` error (e.g., `OWNER_PIN_REQUIRED_FOR_DISCOUNT` when a new line discount was added, or `MENU_ITEM_UNAVAILABLE`) is swallowed into `PosBilling`'s `errorBanner` behind the modal backdrop. `TableGridModal` receives `null` and silently aborts with no visible error or proforma printout.
- **Exact Root Cause:**
  `PosBilling.tsx:1731` passes `onSaveActiveOrder={() => executeSaveOpenOrder(undefined, true)}` without setting `throwOnError = true` (the third argument of `executeSaveOpenOrder` at `PosBilling.tsx:590`). As a result, `executeSaveOpenOrder` catches the error and returns `null` instead of throwing to `TableGridModal.tsx:157`'s `try/catch` (`setError(...)`).
- **Proposed Minimal Fix (Ponytail style):**
  Pass `throwOnError = true` at `PosBilling.tsx:1731`:
  `onSaveActiveOrder={() => executeSaveOpenOrder(undefined, true, true)}`
  (`executeSaveOpenOrder` already runs `humanizePosError` at `PosBilling.tsx:649` before rethrowing.)
- **Risk if Changed:**
  Minimal. Only affects the error path of **Save Tab & Print Proforma** inside `TableGridModal`.

---

### UI-3 — Reducing an Approved Order Discount in `CheckoutModal` Prompts for Owner PIN
- **Severity:** `Minor`
- **Location:**
  - `apps/pos/src/renderer/components/CheckoutModal.tsx:165-167`
- **Plain-English Problem:**
  When settling an open order that already has an Owner-approved discount, reducing the Order Discount in `CheckoutModal` still displays `Owner PIN (Required for Discount)` and blocks settlement until an Owner PIN is entered, even though the backend allows lowering an already-approved discount.
- **Exact Root Cause:**
  `CheckoutModal.tsx:167` checks `orderDiscountPaise !== clampedInitialOrderDiscount` instead of `orderDiscountPaise > clampedInitialOrderDiscount`.
- **Proposed Minimal Fix (Ponytail style):**
  Change `orderDiscountPaise !== clampedInitialOrderDiscount` to `orderDiscountPaise > clampedInitialOrderDiscount` at `CheckoutModal.tsx:167`.
- **Risk if Changed:**
  Minimal. Backend `resolveDiscountApproval` (`orderService.ts:614`) remains the authoritative boundary check.

---

### UI-4 — `Escape` with Held Takeaway Popover Open Also Clears Menu Search
- **Severity:** `Minor`
- **Location:**
  - `apps/pos/src/renderer/components/PosBilling.tsx:264-273, 950-953`
  - `apps/pos/src/renderer/components/MenuCatalogPane.tsx:246-256`
- **Plain-English Problem:**
  If a cashier has text in the menu search bar and opens the `Held (N)` takeaway popover, pressing `Escape` closes the popover and simultaneously clears the search filter.
- **Exact Root Cause:**
  `showHeldPopover` is not included in `anyModalOpen` (`PosBilling.tsx:264-273`) and `PosBilling.tsx:950-953` does not call `e.stopPropagation()` when closing `showHeldPopover`, so `MenuCatalogPane`'s `window` `keydown` listener handles the same `Escape` event.
- **Proposed Minimal Fix (Ponytail style):**
  Call `e.stopPropagation()` inside the `s.showHeldPopover` branch at `PosBilling.tsx:951`.
- **Risk if Changed:**
  Minimal.

---

## Backend Fix Proposals

### BE-1 — `cancelKotItem` Checks Owner PIN Before Validating Non-Empty Reason
- **Severity:** `Minor`
- **Location:**
  - `apps/pos/src/main/services/orderService.ts:956-965`
- **Plain-English Problem:**
  If `cancelKotItem` is called directly with an empty/whitespace `reason`, `verifyOwnerPin` executes first, which can increment `auth_failed_attempts` or trigger `PIN_RATE_LIMITED` before rejecting the missing reason.
- **Exact Root Cause:**
  `verifyOwnerPin(db, ownerPin)` (`orderService.ts:956`) runs before `if (!reason.trim()) throw new Error('CANCEL_REASON_REQUIRED')` (`orderService.ts:962-965`).
- **Proposed Minimal Fix (Ponytail style):**
  Validate `const trimmedReason = reason.trim(); if (!trimmedReason) throw new Error('CANCEL_REASON_REQUIRED');` before `verifyOwnerPin(db, ownerPin)` (keeping `verifyOwnerPin` outside `db.transaction()` per `B1`).
- **Risk if Changed:**
  Minimal. Preserves `B1` lockout persistence on invalid Owner PINs.

---

### BE-2 — Positive Round-Off on Thermal Receipt Lacks `+` Prefix
- **Severity:** `Minor`
- **Location:**
  - `apps/pos/src/main/printing/escposFormatter.ts:575`
- **Plain-English Problem:**
  When `round_off_paise` is positive (e.g., `+40` paise), the billing UI displays `+₹0.40`, whereas the printed 80mm thermal bill prints `Rs.0.40` without a `+` sign.
- **Exact Root Cause:**
  `escposFormatter.ts:575` passes `order.round_off_paise` directly to `formatCurrency`, which prefixes `-` for negative values and nothing for positive values.
- **Proposed Minimal Fix (Ponytail style):**
  Prefix `+` when `order.round_off_paise > 0` (e.g., `` `${order.round_off_paise > 0 ? '+' : ''}${formatCurrency(order.round_off_paise, sym)}` ``).
- **Risk if Changed:**
  Minimal; check `printing.test.ts` expectations if any snapshot asserts the exact `Round-off` string.
