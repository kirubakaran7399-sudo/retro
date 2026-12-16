# Billing Page 50x Playwright & UI/UX Review

**Date:** 2026-12-16  
**Target:** `THE RETRO CAFETERIA POS` (`apps/pos/out` snapshotted to `.swarm-scratch/billing50-out`, isolated `--user-data-dir=.swarm-scratch/billing50-userdata`, `printer_name = NO-PRINTER-TEST`)  
**Viewports Audited:** `1366x768` (default) and `1024x700` (minimum window size)

---

## 1. Test Run Summary

- **50-Cycle Continuous Playwright Run (`billing50-clean.js`):**
  - **Passed:** `35 / 50` cycles
  - **Failed:** `15 / 50` cycles — **13** due to `Alt+3` / `Alt+1` channel shortcuts being intermittently ignored after settlements on Windows Electron (see Finding #2), plus **2** test-selector mismatches in Cycle 20 (`Merge` button locator) and Cycle 21 (`OwnerPinModal` hidden `sr-only` PIN input).
  - **Console Errors:** `0`
  - **Uncaught Page Errors:** `0`
- **SQLite Invariant Verification (across all `50` settled orders in `billing50-userdata/retro-pos.sqlite`):**
  - Total orders created: `53` (`50` `SETTLED`: `32` `TAKEAWAY`, `16` `ZOMATO`, `2` `DINE_IN`)
  - `taxable_paise + cgst_paise + sgst_paise + round_off_paise === total_paise`: **0 violations (`50/50` exact)**
  - `0%` GST (`cgst_paise === 0 && sgst_paise === 0`) on Aggregator (`ZOMATO`) orders: **0 violations (`16/16` exact)**
  - Double-click `Confirm & Print` safety (Cycle 25): **PASS** (`1` order created, no duplicate)
- **Live Production DB Proof (`%APPDATA%\@retro\pos\retro-pos.sqlite*`):**
  - Verified identical `LastWriteTime` and `Length` before and after all runs:
    - `retro-pos.sqlite`: `12/15/2026 3:40:21 PM` (`200,704` bytes)
    - `retro-pos.sqlite-shm`: `12/16/2026 7:49:49 AM` (`32,768` bytes)
    - `retro-pos.sqlite-wal`: `12/16/2026 9:30:03 AM` (`1,231,912` bytes)

---

## 2. Findings (Adversarial UI, Colour, Feature & Functional Audit)

### `[UI]` `[Major]` 1. White text on `#D98A1F` amber fails WCAG contrast (`2.76:1`) across Billing controls
- **Where:** `apps/pos/src/renderer/components/PosBilling.tsx:1054,1064-1065`, `TableGridModal.tsx:363`, `MenuCatalogPane.tsx` (`Text`/`Photo` toggle), `VariantAddonModal.tsx` (`₹`/`%` toggle), `CheckoutModal.tsx` (`Cash` payment tab)
- **Repro Steps:**
  1. Open Billing page (`1366x768`) and inspect active channel pill (`Takeaway` / `Swiggy`), running table count badge (`2`), `Text`/`Photo` toggle, `RUNNING` badge in `TableGridModal`, and `Cash` tab in `CheckoutModal`.
  2. Measure computed contrast ratio of `rgb(255, 255, 255)` on `rgb(217, 138, 31)` (`#D98A1F`).
- **Expected:** Text on `#D98A1F` uses dark espresso (`#2B1E16`) consistently (as the `All` category pill in `MenuCatalogPane` already does) or a darker amber background meeting `>= 4.5:1` WCAG AA contrast.
- **Actual:** Contrast ratio is **`2.76:1`**, failing WCAG AA for normal and large text, and creating an inconsistent mix of `#FFFFFF` and `#2B1E16` text on the same `#D98A1F` surface.

### `[UI]` `[Major]` 2. `Alt+1` and `Alt+3` channel shortcuts intermittently ignored on Windows Electron after settlements
- **Where:** `apps/pos/src/renderer/components/PosBilling.tsx:982-995` and `apps/pos/src/main/index.ts:55-70`
- **Repro Steps:**
  1. Settle a `Takeaway` order (`CheckoutModal` closes) and press `Alt+3` (Swiggy), or settle a `Zomato` order and press `Alt+1` (Dine-In).
  2. Observe `billing50-clean.js` Cycles `8, 12, 15, 27, 29, 32, 34, 37, 39, 42, 44, 47, 49`.
- **Expected:** `Alt+1..4` reliably switches channels (`Dine-In`, `Takeaway`, `Swiggy`, `Zomato`) after any settlement.
- **Actual:** `Alt+3` (after `Takeaway`) and `Alt+1` (after `Zomato`) were repeatedly ignored even after blurring active inputs, leaving the POS on the previous channel. Root cause: `BrowserWindow` does not suppress the Windows native menu bar (`autoHideMenuBar` / `Menu.setApplicationMenu(null)`), allowing `Alt` key sequences to be intercepted by Electron/Windows menu mnemonics depending on post-modal focus state.

### `[UI]` `[Major]` 3. `TableGridModal` silently ignores `Escape` while a print job is in flight (`busyRef.current`)
- **Where:** `apps/pos/src/renderer/components/TableGridModal.tsx:68`
- **Repro Steps:**
  1. Open `TableGridModal`, click `Proforma` on an occupied table when the printer is offline (`NO-PRINTER-TEST`, 5s spooler timeout).
  2. Press `Escape` while the print job is pending.
- **Expected:** Either `Escape` closes the modal (non-blocking print continues in background) or a clear status message indicates why closing is deferred.
- **Actual:** `if (busyRef.current) return;` silently drops `Escape`, leaving the user trapped in `TableGridModal` until the print timeout finishes (observed in `task-65` Cycle 18→19).

### `[UI]` `[Minor]` 4. `TableGridModal` free table cards stretch unevenly in rows with occupied tables & lack explicit `Pay-First` button
- **Where:** `apps/pos/src/renderer/components/TableGridModal.tsx:325-393`
- **Repro Steps:**
  1. Hold `T1` and `T2`, then open `TableGridModal` (`1366x768`).
  2. Inspect `T3` and `T4` (FREE) next to `T1` and `T2` (RUNNING), and look for a `Pay-First` option.
- **Expected:** Free cards maintain uniform compact height (or align cleanly) and `TableGridModal` offers an explicit `Pay-First` action alongside `T1`–`T12`.
- **Actual:** `T3` and `T4` stretch vertically to match `T1`/`T2`'s `Proforma` + `Move` footer height, leaving large blank whitespace. `Pay-First` has no button inside `TableGridModal` (it only works implicitly by not picking a table).

### `[UI]` `[Minor]` 5. Category pill `Momos` clipped under right scroll arrow at `1366x768` & redundant `Takeaway` badge
- **Where:** `apps/pos/src/renderer/components/MenuCatalogPane.tsx:457-497` and `PosBilling.tsx:1078-1115`
- **Repro Steps:**
  1. Open Billing at `1366x768` and select `Takeaway`.
- **Expected:** Category scroll container uses a clean edge fade or padding so pills aren't hard-clipped mid-letter (`Momc...`), and the sub-header avoids repeating `Takeaway` directly beneath the active `Takeaway` channel pill.
- **Actual:** `Momos` is hard-clipped behind the `>` button, and `Takeaway` appears twice vertically stacked.

### `[UI]` `[Minor]` 6. Single-price items with add-ons skip `VariantAddonModal` on tile click
- **Where:** `apps/pos/src/renderer/components/PosBilling.tsx:520`
- **Repro Steps:**
  1. Click a menu item that has `addonIds.length > 0` and `has_variants === false`.
- **Expected / UX Note:** Cashiers expecting add-on selection on click must notice and click the small pencil icon on the cart row instead. (Intentional per code comment at `PosBilling.tsx:518-519`, but a discoverability friction point.)

### `[UI]` `[Minor]` 7. Failed print toast stack covers `Hold` and `Confirm Order` buttons in bottom-right
- **Where:** `apps/pos/src/renderer/App.tsx` (failed print toast container)
- **Repro Steps:**
  1. Trigger 3+ orders/KOTs while printer is offline (`NO-PRINTER-TEST`).
- **Expected:** Error toasts should not obscure primary `Hold` / `Confirm Order` CTA buttons.
- **Actual:** The bottom-right toast stack (`+9 more failed prints | Dismiss all`) sits directly over `Hold` and `Confirm Order` until dismissed.

---

## 3. What Passed Cleanly

- **PinLock (`0000` / `1234`):** Invalid PIN error, numeric entry, and session unlock worked cleanly.
- **Menu Catalog (`1366x768` & `1024x700`):** Zero horizontal document overflow (`docOverflow: false`), zero clipped buttons, `F2` search focus & clear, `Text` / `Photo` view modes, and `SOLD OUT` overlay blocking clicks all worked.
- **Cart & Pricing Math:** `+` / `-` / remove, empty-cart `F8` guard, high-quantity (`25x`) calculation, `VariantAddonModal` (variants, add-ons, kitchen notes, line discount + Owner PIN `9999` rejection / `1234` approval), `CheckoutModal` (Cash over-tendered change, UPI, Card, Order Discount), and double-click `Confirm & Print` idempotency all passed.
- **Aggregator & Dine-In Core Flows:** 4-digit pickup ID validation (rejecting 3-digit `123` and non-numeric `abcd`), `0%` GST Section 9(5) accounting, `Hold / KOT` (`F4`), `TableGridModal` proforma & move to empty table, and `Esc` closing `VariantAddonModal` / `CheckoutModal` / `ShortcutsModal` all passed.
