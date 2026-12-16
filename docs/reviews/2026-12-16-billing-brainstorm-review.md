# Billing Screen Brainstorming Review — THE RETRO CAFETERIA POS

**Date:** 2026-12-16  
**Reviewer:** Agent 3 (Billing Brainstorming Reviewer)  
**Scope (Read-Only):** `PosBilling.tsx`, `MenuCatalogPane.tsx`, `VariantAddonModal.tsx`, `TableGridModal.tsx`, `CheckoutModal.tsx`, `OwnerPinModal.tsx`, `App.tsx`, and `docs/reviews/2026-12-16-ux-counter-review.md`.

---

## 1. What Helps Counter Speed & Accuracy Today

From a café cashier and owner standpoint, the Billing screen already gets the core rush-hour fundamentals right:

- **One-tap entry for simple items (`PosBilling.tsx:518-535`):** Single-price items—even those with optional add-ons—add `qty: 1` immediately on tap instead of forcing a modal every time. Only items with variants open `VariantAddonModal`, while the pencil (`✎`) and clickable row handle add-ons, notes, and line discounts on demand.
- **Fast search & keyboard flow (`MenuCatalogPane.tsx:148-161`, `PosBilling.tsx:935-1001`):** `F2` focuses and selects search, matching both item name and `short_code`. `F4` holds/sends KOT, `F8` opens Checkout, `Alt+1..4` switches channels, and `?` opens the shortcut guide. Duplicate identical lines merge automatically (`PosBilling.tsx:475-501`).
- **KOT & table tab guardrails (`TableGridModal.tsx`, `VariantAddonModal.tsx`):**
  - `T1–T12` show `Free` vs. `Running` status, running total, item count, and elapsed time.
  - Merging onto an occupied table shows an explicit `Confirm Merge` banner with both totals.
  - Printing a Proforma on a tab with unsaved edits prompts `Save Tab & Print Proforma` vs. `Print Saved Only`.
  - Once a KOT is printed (`kotPrintedQty > 0`), variant, add-ons, and notes lock, and reducing quantity below `kotPrintedQty` routes through `OwnerPinModal` (`Cancel KOT Item`) with a mandatory reason and Cancel KOT print.
  - `Split Line` lets a cashier split 1 unit off with its own kitchen note (`Less Sugar`, `No Ice`, etc.) without editing the whole line.
- **Channel & GST discipline (`PosBilling.tsx:291-293, 438`, `CheckoutModal.tsx:393-398`):** Switching channels automatically reprices cart lines. `Swiggy` and `Zomato` enforce a 4-digit pickup code both in the cart header and in Checkout, clearly display `0% GST (Sec 9(5))`, and hide `Hold` and customer phone fields.
- **Checkout & double-submit safety (`CheckoutModal.tsx`, `PosBilling.tsx`):** Synchronous ref locks (`holdingRef`, `isSubmittingRef`, `submittingRef`) prevent duplicate KOTs or double-settled bills. The `Cash` tab auto-selects the tendered field, offers `Exact`, `₹100`, `₹200`, `₹500` quick buttons, and computes live change due. Customer phone lookup auto-fills returning guest names.

---

## 2. Design & Workflow Friction

### A. Double Owner-PIN Prompt on Line Discounts (Bug / Friction)
- **What happens today:** In `VariantAddonModal.tsx:223-255`, if a cashier enters a line discount, the modal asks for the Owner PIN, verifies it via `window.posApi.verifyOwnerPin(trimmedPin)`, and passes `ownerPin` in `onConfirm(...)`. However, `PosBilling.tsx:1531-1586` destructures `{ variant, addons, notes, qty, discountPaise }` and **ignores `ownerPin`**, leaving `discountIsPreApproved` (`PosBilling.tsx:343-349`) as `false`.
- **Counter impact:** When the cashier then clicks `Hold` (`PosBilling.tsx:675-679`) or `Confirm Order` (`CheckoutModal.tsx:165-167`), the POS asks the Owner to enter their PIN **a second time** for the same discount.
- **Related friction:** `VariantAddonModal` (`VariantAddonModal.tsx:485-494`) and `CheckoutModal` (`CheckoutModal.tsx:668-684`) use plain `<input type="password">` boxes instead of the touch-friendly 10-digit keypad used in `OwnerPinModal`. Also, editing any item on a held tab that already had an approved discount resets `discountIsPreApproved` to `false` whenever `totalDiscountPaise !== activeOpenOrder.discount_paise`.

### B. No Bulk Quantity Entry
- **What happens today:** Cart rows (`PosBilling.tsx:1338-1360`) and `VariantAddonModal` (`VariantAddonModal.tsx:535-558`) only offer `-` and `+` steppers.
- **Counter impact:** Taking a bulk/office order (e.g., 25 filter coffees or 30 samosas) requires 24–29 taps per item.

### C. Unclear `Hold` Behavior & Table/Channel Switching Friction
- **`Hold` means two different things:** On `Dine-In`, `Hold` saves the table tab and **prints a kitchen KOT** (`Saved T1 tab & sent KOT`). On `Takeaway`, `Hold` saves a token **without printing a KOT** (`skipKot: true` at `PosBilling.tsx:622`). Both buttons simply say `Hold` (`PosBilling.tsx:1472`), which can confuse new cashiers about whether the kitchen received the ticket.
- **Tapping `Dine-In` pill always opens `TableGridModal` (`PosBilling.tsx:1045-1047`):** Unlike `Alt+1`, clicking the `Dine-In` pill opens the table grid even when the cashier is already on `Dine-In • T1` and just wanted to check or stay on the cart.
- **Draft-before-table trap (`PosBilling.tsx:738-748`):** If a cashier rings up 4 items on `Dine-In` *before* picking a table, then opens `TableGridModal` and taps an occupied table (`T2`), the POS only offers `"Discard & Load"` or `"Keep Working"`—there is no `"Add items to T2"` option.
- **Silent wipe on channel switch (`PosBilling.tsx:428-442`):** Switching from a loaded saved table (`activeOpenOrder`) with no unsaved edits to `Takeaway` silently clears the cart, and switching away from `Swiggy`/`Zomato` silently wipes an entered 4-digit pickup code and packaging fee.

### D. Checkout & Split-Payment Friction
- **Always defaults to `Cash` (`CheckoutModal.tsx:212`):** Even if most café counter orders are UPI, every checkout starts on `Cash`, adding an extra tap to switch to `UPI`.
- **Split payment gaps (`CheckoutModal.tsx:489-493, 1016-1121`):**
  - `Cash` inside `Split` hardcodes `cashTenderedPaise: row.amountPaise`. If a customer pays ₹200 UPI + a ₹500 cash note on a ₹450 bill, the cashier cannot enter ₹500 tendered to calculate the ₹250 change.
  - There are no quick split helpers (e.g., `50/50`), only manual typing.

### E. Passive Printer-Offline Visibility
- Round 2 fixed the `Print Failed` toast overflow (`App.tsx:561-594`), so failed prints no longer block counter clicks. However, there is still **no persistent printer status pill** in the top header (`App.tsx:327-380`). If the ATPOS HL-300 is unplugged or out of paper at opening, the cashier only learns after attempting the first KOT or bill.

---

## 3. Concrete Improvement Approaches

### 1. Bulk Quantity Entry
- **Approach A — Tap-to-edit quantity popover (Recommended):** Keep `-` / `+` for 1-tap changes, and make the quantity number (`line.qty` in `PosBilling` and `qty` in `VariantAddonModal`) a button that opens a small numeric keypad/input (`1–999`, respecting `minQty = kotPrintedQty`).
  - *Trade-off:* Zero visual clutter on normal 1–2 item rows, prevents accidental `9999` typos into an always-open input, and works cleanly on both touchscreens and keyboards.
- **Approach B — Always-inline `<input>` in every cart row:**
  - *Trade-off:* Faster with a physical keyboard, but cramped in the 36% cart column and prone to accidental focus/typing on touchscreens.
- **Approach C — Quick `+5` / `+10` chips inside `VariantAddonModal`:**
  - *Trade-off:* Helps for multiples of 5, but still awkward for exact counts like `18` or `24`, and doesn't help single-price items already in the cart.

### 2. Discount & Owner PIN Flow
- **Approach A — Fix the `ownerPin` handoff + unify touch PIN entry (Recommended):**
  1. Store the verified `ownerPin` (or a per-session/per-order approval flag for the verified line discount) when `VariantAddonModal` returns `ownerPin`, so `Hold` and `Checkout` do not re-prompt for an already-verified line discount.
  2. Replace the raw `<input type="password">` in `VariantAddonModal` and `CheckoutModal` with a compact trigger button (`Authorize with Owner PIN`) that opens `OwnerPinModal` (which already has the 10-digit touch keypad and `Enter`/`Esc` handling).
  - *Trade-off:* Eliminates the double-PIN bug and gives consistent touchscreen PIN UX without duplicating keypad code.
- **Approach B — Move all discounts to `CheckoutModal` only:**
  - *Trade-off:* Simplifies `VariantAddonModal`, but prevents setting comped/discounted items before holding a Dine-In tab.

### 3. `Hold` Clarity & Table-Switch Safety
- **Approach A — Context-aware labels + "Add to Table" option (Recommended):**
  1. Label the button **`Send KOT`** when `channel === 'DINE_IN'` and **`Hold Token`** when `channel === 'TAKEAWAY'` (keeping `F4` for both).
  2. When a cashier has an unassigned draft (`!activeOpenOrder && cart.length > 0`) and selects an occupied table in `TableGridModal`, offer **`Add Items to T2`** alongside **`Discard & Load T2`**.
  3. Only open `TableGridModal` from the `Dine-In` pill if `!selectedTable` (or via the dedicated `Dine-In • T1` badge button in the sub-header).
  - *Trade-off:* Minimal UI change; prevents accidental modal popups and lost drafts during rush hour.
- **Approach B — Require selecting a table before adding any `Dine-In` items:**
  - *Trade-off:* Eliminates unassigned drafts completely, but slows down a cashier who starts tapping items while asking the guest "Dine-in or takeaway?".

### 4. Checkout Speed, Split Cash Change & Printer Status
- **Approach A — Remember last tender (or configurable default) + Split Cash Tendered + Header Printer Pill (Recommended):**
  1. Add a small passive `Printer: Ready / Offline` pill in the top header (`App.tsx`) using `getPrinterStatus()` on startup/focus and after print failures.
  2. On `CheckoutModal` `Split` tab, when one leg is `CASH`, allow entering `Cash Tendered` (`>=` cash leg) and show `Change to Return`.
  3. Either remember the last used tender tab in `localStorage` or let the Owner pick the default (`Cash` vs. `UPI`).
  - *Trade-off:* Saves 1 tap on every UPI rush order, fixes mixed Cash+UPI change math, and surfaces printer issues before the first customer waits.
- **Approach B — Add separate `Pay Cash` / `Pay UPI` buttons directly on `PosBilling`:**
  - *Trade-off:* Saves opening Checkout for simple orders, but bypasses customer phone entry, packaging/discount edits, and change calculation.

---

## 4. Open Questions for the Owner

1. **Default Checkout Tender:** At your counter, do most walk-in/dine-in guests pay by **UPI** or **Cash**? Should Checkout always open on `Cash`, open on `UPI`, or remember the last-used method?
2. **Takeaway `Hold` & Kitchen KOT:** When a cashier holds a Takeaway order (`Hold`), should it stay silent until paid (as it does today), or should it print a kitchen KOT right away so the kitchen can start preparing?
3. **Discretionary Cashier Discounts:** Should *every* discount (even ₹5–₹10 rounding down for a regular) require the Owner PIN, or should cashiers have a small cap (e.g., up to ₹20 or 5%) without calling you?
4. **Unassigned Dine-In Cart + Occupied Table:** If a cashier taps items before picking a table and then taps an already-running table (`T2`), should the POS offer to **add those items to `T2`**, or force them to pick the table first?
