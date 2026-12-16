# Counter UX & Bug Review — THE RETRO CAFETERIA POS (Round 1)

**Date:** 2026-12-16  
**Reviewer:** `ux-counter` (Agent #1, Counter POV)  
**Target Build:** `C:\retro\apps\pos\out` (`v0.1.3`) snapshotted to `C:\retro\.swarm-scratch\counter-out` with isolated `--user-data-dir=C:\retro\.swarm-scratch\counter-userdata` and `printer_name = NO-PRINTER-TEST`.  
**Live DB Safety:** `%APPDATA%\@retro\pos\retro-pos.sqlite` (`12/15/2026 3:40:21 PM`, 200,704 bytes) and `-wal` (`12/16/2026 8:40:00 AM`, 1,013,552 bytes) remained completely untouched before and after all runs.

---

## 1. What a Cashier Experiences Today

### What Works Well
- **Fast, keyboard-friendly counter billing:** `F2` focuses search immediately, `F4` triggers Hold/KOT, `F8` opens Checkout, `Esc` closes modals (including `OwnerPinModal`), and `?` shows a clean shortcut cheat-sheet (`06-help-shortcuts.png`).
- **Low-friction item entry:** Simple items (and items with only optional add-ons like `Milk Chocolate Drizzle`) add to the cart in one tap (`12-addon-modal-waffle.png`), while variant items (`Club Sandwich`) open `VariantAddonModal` with variant pills, add-ons, quick kitchen-note chips, and line discount (`11-variant-modal-club-sandwich.png`).
- **Clear Dine-In table & KOT workflow:** `T1`–`T12` show `RUNNING` total, item count, elapsed minutes, `Proforma`, and `Move` (`13-table-grid-t1-occupied.png`). Moving onto an occupied table prompts an explicit `Confirm Merge` banner (`21-merge-t2-into-t3.png`), and reducing a KOT-printed item opens `Cancel KOT Item` with reason + Owner PIN (`23-cancel-kot-modal.png`).
- **Accurate GST & channel separation:**
  - `Dine-In` and `Takeaway` compute 5% GST inclusive (`2.5% CGST + 2.5% SGST`).
  - `Swiggy` and `Zomato` enforce a 4-digit pickup code in the cart header (`Confirm Order` stays disabled for 3-digit codes) and clearly show `0% GST (Sec 9(5))` (`29-swiggy-0pct-gst.png`).
  - Audited all 6 settled/voided orders in SQLite: **0** integer-paise math mismatches (`taxable_paise + cgst_paise + sgst_paise + round_off_paise === total_paise`) and **0** non-zero GST on aggregator orders.
- **Cashier Menu Availability without Owner PIN:** Cashiers can open `Inventory -> Menu Availability` and mark items `Sold Out` / `In Stock` in one click without an Owner PIN (`17-inventory-cashier-menu-availability.png`, `18-billing-burger-sold-out.png`), while `Raw Stock & Valuation` remains Owner-PIN-gated.
- **Double-submit & empty-cart safety:** `Hold` and `Confirm Order` are disabled on empty carts (`03-billing-home.png`); double-clicking `Confirm & Print` settles only one order.

### What Confuses or Slows Down a Cashier
- **Offline/missing printer error floods the workspace:** When the printer is offline or misnamed, `Print Failed` toasts show a raw PowerShell stack trace (`Exception calling "SendBytes"... At line:114... ~~~~`) that overflows the card, covers its own `×` button, and blocks clicks on menu tiles and `4-Digit Pickup Code` (`10-after-hold-offline-printer.png`, `29-swiggy-0pct-gst.png`, `34-orders-history.png`).
- **Lockout feedback is opaque:** After 9 wrong PINs, `PinLock` shows `"Authentication failed"` instead of `"Too many wrong PINs — wait 30s"`, and leaves the 4 wrong dots `••••` filled in (`02-pin-wrong-9.png`).
- **No bulk quantity input:** Cart/modal quantities only have `-` / `+` buttons (`32-huge-qty-cart.png`), which prevents `99999` typos but is tedious for bulk catering/party orders (e.g. 30–50 coffees).

---

## 2. Findings (New Bugs & UX Defects)

### Summary
- **Blocker:** 0 new
- **Major:** 1 (`CTR-M1`)
- **Minor:** 3 (`CTR-m1`, `CTR-m2`, `CTR-m3`)
- **Confirmed from Existing Backlog (`2026-12-16-egm-backlog.md`):** `B2`, `m1`, `m2`

---

<a id="ctr-m1"></a>
### CTR-M1 [Major]: Offline-printer `Print Failed` toasts show raw PowerShell stack traces, overflow over their close button, and block counter clicks
- **Repro Steps:**
  1. Set `printer_name` to an offline/non-existent Windows queue (e.g. `NO-PRINTER-TEST`).
  2. Hold `T1`, settle a bill, or void an order.
- **Expected:** A concise, wrapped error message (e.g., `Printer "NO-PRINTER-TEST" is offline or invalid. Retry Print`) inside a toast that does not overflow or block the active billing/orders workspace.
- **Actual:** `toast.error` renders the full PowerShell `SendBytes` exception with an unbroken `~~~~` underline inside `flex-1` without `min-w-0` or `break-words`/`break-all`. The text overflows `w-80`, pushes the `×` (`Dismiss print alert`) button outside the toast card, overlaps the `4-Digit Pickup Code` field, and stacked `pointer-events-auto` toasts at `top-14 left-1/2` intercept clicks on menu tiles (`Milk`) and `OrdersHistory` rows.
- **Root Cause:**
  - `apps/pos/src/renderer/App.tsx:551-593` (`flex-1 text-xs` missing `min-w-0` and `break-words`; `top-14 left-1/2` placement over the primary workspace).
  - `apps/pos/src/main/printing/windowsSpooler.ts` (raw PowerShell stderr propagated to UI).
- **Screenshots:**
  - `C:\Users\kirub\.gemini\antigravity\brain\db988d80-2fbc-4488-a1f8-3dda54cd6bf7\shots\10-after-hold-offline-printer.png`
  - `C:\Users\kirub\.gemini\antigravity\brain\db988d80-2fbc-4488-a1f8-3dda54cd6bf7\shots\29-swiggy-0pct-gst.png`
  - `C:\Users\kirub\.gemini\antigravity\brain\db988d80-2fbc-4488-a1f8-3dda54cd6bf7\shots\34-orders-history.png`

---

<a id="ctr-m2"></a>
### CTR-m1 [Minor]: `PinLock` does not clear the 4 entered PIN dots when `PIN_RATE_LIMITED` (or any thrown error) occurs
- **Repro Steps:**
  1. On `PinLock`, enter `9999` + `Enter` 9 times.
  2. Wait 30 seconds for lockout to expire and type `0000`.
- **Expected:** The PIN dots clear on error so the cashier can immediately type `0000` after cooldown.
- **Actual:** `PinLock.tsx:64-66` (`catch (err)`) does not call `setPinSync('')` (unlike `if (!session)` at line 60), leaving `••••` in the box so subsequent digits append to the old PIN (`99990000`).
- **Root Cause:** `apps/pos/src/renderer/components/PinLock.tsx:64-66`.
- **Screenshot:** `C:\Users\kirub\.gemini\antigravity\brain\db988d80-2fbc-4488-a1f8-3dda54cd6bf7\shots\02-pin-wrong-9.png`

---

<a id="ctr-m3"></a>
### CTR-m2 [Minor]: Cancelling `OwnerPinModal` on `Inventory -> Raw Stock & Valuation` leaves Cashier on the locked tab
- **Repro Steps:**
  1. Log in as Cashier (`0000`) and open `Inventory` (starts on `Menu Availability`).
  2. Click `Raw Stock & Valuation`, then press `Esc` or `Cancel` on `OwnerPinModal`.
- **Expected:** Cashier returns to `Menu Availability` (since `Raw Stock & Valuation` was not unlocked).
- **Actual:** Active tab remains on `Raw Stock & Valuation` (locked state), hiding `Menu Availability` until the cashier clicks `Menu Availability` again.

---

<a id="ctr-m4"></a>
### CTR-m3 [Minor]: `Void Invoice` modal lacks an on-screen PIN pad (unlike `PinLock` and `Cancel KOT Item`)
- **Repro Steps:** Open `Orders & Reprints` -> click a settled order -> click `Void (Credit Note)`.
- **Expected:** Touch-friendly 10-digit PIN pad consistent with `Cancel KOT Item` (`23-cancel-kot-modal.png`).
- **Actual:** `OrdersHistory.tsx:996-1004` renders a plain `<input type="password">` (`36-void-modal.png`).

---

### Confirmed Existing Backlog Items (Not Re-Reported)
- **B2:** Marking `Classic Veg Burger` Sold Out as Cashier blocked adding `Milk` and holding `T1` with `MENU_ITEM_UNAVAILABLE: 5` (`18-billing-burger-sold-out.png`, `19-b2-repro.png`).
- **m1:** `PIN_RATE_LIMITED` displayed `"Authentication failed"` (`02-pin-wrong-9.png`); `MENU_ITEM_UNAVAILABLE: 5` displayed raw code (`19-b2-repro.png`).
- **m2:** `OrdersHistory` detail for `RC/26-27/0002` (₹50 tendered on ₹10 order) showed `₹10.00` `CASH` without tendered/change details (`35-order-detail-cash.png`).

---

## 3. Helpful Existing Features & Ranked New-Feature Suggestions

### Helpful Existing Features
- **One-tap add for add-on-only items + pencil edit (`✎`):** Keeps rush-hour billing fast while still supporting add-ons, kitchen notes, and line splitting.
- **Cashier `Menu Availability` tab:** Lets counter staff 86 items immediately without interrupting the Owner.
- **Explicit `Confirm Merge` banner & `Cancel KOT` audit:** Prevents accidental table merges and tracks kitchen cancellations cleanly.

### Ranked New-Feature Suggestions
1. **High Value — Printer-offline / Kitchen-screen fallback & concise error toast:** Humanize Win32 spooler errors (`"Printer offline or not found"`), wrap text inside a corner toast, and optionally show a small header printer-status pill so offline printers never block billing.
2. **Medium Value — Tap-to-edit quantity popover (1–999) in Cart & Modal:** Keep `-`/`+` for 1-tap changes, but allow tapping the quantity number to enter bulk counts (e.g., 25 teas) without 24 clicks.
3. **Low Value — Consistent touch PIN pad in `Void Invoice`:** Reuse the keypad pattern from `Cancel KOT Item` for touch-screen counters.

---

## Round 2 Results

**Tested Build:** `C:\retro\apps\pos\out` snapshotted to `C:\retro\.swarm-scratch\counter-out-r2` with isolated `--user-data-dir=C:\retro\.swarm-scratch\counter-userdata-r2` and `printer_name = NO-PRINTER-TEST`.

### Fixed
- **CTR-M1 (Fixed):** Offline/invalid printer `Print Failed` toasts now display a concise message (`The printer name is invalid`) inside a bottom-right corner card with `×` cleanly inside the card, without overflowing or blocking menu tiles (`Milk`) or `4-Digit Pickup Code` (`r2-03-ctr-m2-after-esc.png`, `r2-05-orders-cash-tendered.png`).
- **CTR-m1 (Fixed):** `PinLock` clears all 4 PIN dots (`R2_FILLED_DOTS_ON_ERR: 0`) on `PIN_RATE_LIMITED`; typing `0000` after the 30s cooldown unlocks without needing `Clear`/`Esc`.
- **CTR-m2 (Fixed):** Cancelling `OwnerPinModal` on `Inventory -> Raw Stock & Valuation` shows a clear `Owner Authorization Required` card with a working `Back to Menu Availability` button (`r2-03-ctr-m2-after-esc.png`).
- **CTR-m3 (Fixed):** `Void Invoice` modal now includes a 10-digit touch PIN pad matching `Cancel KOT Item` (`r2-06-void-modal-keypad.png`).
- **B2 (Fixed):** Holding `T1` after adding `Milk` while `Classic Veg Burger` (already on `T1`) was marked `Sold Out` succeeded (`T1 RUNNING ₹169.00 3 items`).
- **m1 (`PIN_RATE_LIMITED`) (Fixed):** 9th wrong PIN on `PinLock` now displays `"Too many incorrect PIN attempts. Please wait 30 seconds before trying again."` (`r2-01-pin-wrong-9.png`).
- **m2 (Fixed):** `OrdersHistory` detail drawer for `RC/26-27/0001` (₹50 tendered on ₹10 Cash order) now displays `Tendered ₹50.00` and `Change ₹40.00`.

### Not Fixed / Partial
- None in Counter scope.

### New Regressions
- None observed across `PinLock`, `Menu Availability`, `T1` Hold/KOT, `Pay-First` Cash, `Swiggy` 4-digit pickup ID + 0% Sec 9(5) GST, `OrdersHistory`, and `Void (Credit Note)` (`CN/26-27/0001`).
