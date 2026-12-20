# THE RETRO CAFETERIA — Frontend Design Specification (`design.md`)

> **Superseded PIN rule (`v0.1.8+`):** Staff and Owner PINs are now strictly 4 ASCII digits (`0–9`) only across all UI inputs, backend auth, and MCP schemas.

This document is the single source of truth for the **THE RETRO CAFETERIA** Desktop POS frontend (`apps/pos/src/renderer/`). It defines the visual language, `1366×768`-first layout, component behaviors, and billing flows.

---

## 1. Visual Identity & Design Tokens (Warm Retro Light)

Designed for **10+ hour café counter shifts** under bright overhead lighting—zero dark-screen glare, high contrast for fast scanning, and a warm retro diner feel.

### Color Palette
| Token | Hex | Usage |
|---|---|---|
| `--bg-canvas` | `#FBF6EE` | Main app background (Warm Cream) |
| `--bg-surface` | `#FFFFFF` | Cards, cart panel, modals, input fields |
| `--bg-surface-alt` | `#F3EADA` | Secondary surfaces, table headers, subtle hover |
| `--text-primary` | `#2B1E16` | Primary text, item names, totals (Deep Espresso) |
| `--text-secondary` | `#6E5A4B` | Short codes, timestamps, secondary labels |
| `--accent-mustard` | `#D98A1F` | Primary active highlights, running tables, warm accents |
| `--accent-brick` | `#B83B2A` | Primary CTA (`Confirm Order`), destructive/void actions |
| `--accent-brick-hover` | `#9A2F20` | Hover state for primary CTA |
| `--status-success` | `#2E7D4F` | Free tables, Veg dot, Change to Return, In Stock |
| `--status-danger` | `#C62828` | Non-Veg dot, Balance Still Due, Voided/Offline status |
| `--border-subtle` | `#E3D7C5` | Card borders, dividers, input outlines |

### Typography & Numbers
- **Headings / Brand:** Warm geometric sans-serif or retro display (`Plus Jakarta Sans`, `Outfit`, or system fallback `Segoe UI`).
- **UI Body:** Clean sans-serif (`Inter` / `Segoe UI`), base size `13px–14px` for compact `1366×768` density.
- **Prices, Totals & Codes:** Always use `font-variant-numeric: tabular-nums` so rupee columns align vertically.
- **Currency Display:** Show `₹` in the UI (receipts continue using `Rs.` by default per printer settings).

### Spacing & Elevation
- **Border Radius:** `8px` for cards/tiles/buttons, `12px` for modals and popovers, `999px` for channel pills and category chips.
- **Shadows:** Minimal, warm-tinted shadows (`0 2px 8px rgba(43, 30, 22, 0.08)`)—avoid heavy blur.
- **Clean Buttons Rule:** **Never** render keyboard shortcut badges (like `[F2]`, `[F8]`) on buttons. Keep all buttons strictly text-only; shortcuts live inside the `?` modal.

---

## 2. Viewport & Shell Architecture

- **Target Resolution:** Designed primarily for **`1366×768`** and **`1280×720`** Windows laptops (scales cleanly up to `1920×1080`).
- **Window Behavior:** Always opens **maximized**. Zero horizontal page scrolling; vertical scrolling is strictly isolated to the **Item Grid** and **Cart Items List**.

### Minimal Top Header Bar (`48px` height)
Contains only four elements—no printer status dots or clutter on the main billing bar:
1. **Left:** `☰` Menu button (opens Slide-Out Drawer) + **THE RETRO CAFETERIA** wordmark/logo.
2. **Right:** Small `?` icon button (opens Keyboard Shortcuts reference modal) + **Lock** button (locks screen / switches Cashier or Owner).

### Top-Left Slide-Out Navigation Drawer (`260px` width)
Tapping `☰` slides a drawer over the left edge with a light backdrop:
- **Navigation Items:** `Billing` | `Orders` | `Inventory` | `Reports` | `Settings`
- **Safe Draft Auto-Hold:** Switching from `Billing` to any other section **automatically preserves** the active unsaved cart in memory. Returning to `Billing` restores the exact items, table, and channel without data loss.

---

## 3. Main Billing Screen (2-Column Split)

The billing workspace occupies `calc(100vh - 48px)` split into two fixed columns:
- **Left Column (Menu Pane):** `64%` width (`~874px` at `1366px`)
- **Right Column (Live Cart Pane):** `36%` width (`~492px` at `1366px`)

### 3.1 Left Column: Search, Category Strip & Item Grid
1. **Top Control Row (`44px`):**
   - **Search Input:** Full-width search by item name or short code (e.g., `BRG-DD`). Pressing `Enter` on a single match adds it directly to the cart.
   - **View Toggle (`Text` | `Photo`):** Segmented 2-button switch right next to Search. Persists preference locally.
2. **1-Row Horizontal Category Scroll Strip (`42px`):**
   - Single clean row: `All` + all **16 categories** as rounded pills.
   - Includes subtle `<` and `>` scroll arrow buttons on the ends plus horizontal mouse-wheel scrolling.
   - Active category uses `--accent-mustard` background with white/espresso bold text.
3. **Scrollable Item Grid:**
   - **Text Mode (Default / High-Speed):** 4 columns (`~20–24` tiles visible without scrolling on `1366×768`). Each compact tile displays:
     - Top row: Veg (green) / Non-Veg (red) indicator dot + Short Code (`BRG-DD`, muted).
     - Middle: Item Name (2-line clamp, bold `--text-primary`).
     - Bottom: Price (`₹180`, tabular-nums, bold).
     - Subtle left color strip (`3px`) matching category group.
   - **Photo Mode:** 3–4 columns (`~12–15` tiles visible). Each tile displays:
     - Top: Compact `16:10` food thumbnail (`object-fit: cover`).
     - Bottom: Same Veg/Non-Veg dot, Short Code, Item Name, and `₹` Price.
     - **Smart Fallback:** Any item without an uploaded photo automatically renders as a clean retro-tinted text tile (never a broken image box).
   - **Out-of-Stock State:** Items marked Out of Stock in Inventory **remain in their fixed grid position** (preserving cashier muscle memory) but appear greyed out (`opacity: 0.45`, `cursor: not-allowed`) with a crisp **`SOLD OUT`** badge overlay. Clicking does nothing.

### 3.2 Right Column: Live Cart & Order Controls
1. **Channel Pills Bar (`44px`):**
   - Four equal pills: `Dine-In` | `Takeaway` | `Swiggy` | `Zomato`.
   - **`Dine-In` Behavior:** Clicking `Dine-In` (or the active Table badge) opens a **4×3 Visual 12-Table Popover** (`T1`–`T12`):
     - **Free Table:** Soft Green tint (`--status-success`), label `Free`.
     - **Running Table:** Warm Mustard/Amber tint (`--accent-mustard`), shows live running total (e.g., `₹640`) and elapsed time (e.g., `18m`).
   - **`Swiggy` / `Zomato` Behavior:** Immediately reveals a compact **4-Digit Pickup Code** input bar at the top of the cart (mandatory before confirming) and displays a **`0% GST (Sec 9(5))`** tag.
2. **Cart Items List (Flex-grow, scrollable):**
   - **1-Click Add:** Clicking any menu tile immediately adds `qty: 1` (or increments existing matching unmodified line).
   - **Cart Row Layout:** Item Name (+ small subtitle if Add-ons/Kitchen Note/Line Discount applied) | `-` `Qty` `+` stepper | Line Total (`₹`) | Subtle pencil icon to customize.
   - **Row Customize Modal:** Clicking a cart row or its pencil icon opens a fast centered modal for:
     - **Add-ons** (checkboxes with extra price)
     - **Kitchen Note** (quick chips like `No Onion`, `Less Spicy`, `Extra Cheese` + free-text input)
     - **Line Discount** (`%` or `₹`; triggers Owner PIN if threshold exceeded)
     - **Remove Line** button
3. **Totals Summary Block (Compact):**
   - Subtotal | Discount (if any) | CGST (2.5%) + SGST (2.5%) *(or `₹0.00 Sec 9(5)` for Swiggy/Zomato)* | Round-Off
   - **Grand Total** in bold `20px` tabular numerals.
4. **Smart Bottom Action Bar (`52px`):**
   - **Dine-In:**
     - Secondary button: **`Hold`** — saves the table bill and prints a delta KOT (only newly added items) to the kitchen, leaving the table Running (Amber).
     - Primary button (`--accent-brick`): **`Confirm Order`** — opens the Payment Popup to settle and print the Customer Bill (+ any unsent KOT).
   - **Takeaway:**
     - Secondary button: **`Hold`** — parks the paused walk-in cart locally (no KOT printed) so the cashier can serve the next customer and resume it later.
     - Primary button (`--accent-brick`): **`Confirm Order`** — opens the Payment Popup to settle and print Bill + KOT in one go.
   - **Swiggy / Zomato:**
     - Hides `Hold`. Shows full-width primary button **`Confirm Order`** (enabled once the 4-digit Pickup Code is entered), which opens the single-click Aggregator Confirmation.

---

## 4. Payment / Settlement Modal (`Confirm Order`)

Triggered by clicking **`Confirm Order`** on the cart:

### Direct Orders (Dine-In & Takeaway)
- **Header:** Large, unmistakable **Total Payable** (e.g., `₹480`).
- **4 Payment Mode Tabs:** `Cash` | `UPI` | `Card` | `Split`
- **`Cash` Tab:**
  - **Amount Received** input (auto-focused for fast keyboard typing).
  - **1-Click Quick Cash Buttons:** `Exact` | `₹100` | `₹200` | `₹500`.
  - **Live Calculation Banner:**
    - If Received < Total: Shows **Balance Still Due** (e.g., `Collect ₹80 more`) in `--status-danger`.
    - If Received ≥ Total: Shows **Change to Return** (e.g., `Return ₹20`) in **bold green (`--status-success`)**.
- **`UPI` & `Card` Tabs:**
  - Clean 1-click **`Confirm & Print`** button.
  - **Strict Rule:** **No dynamic on-screen UPI QR code** (static counter standee is used).
- **`Split` Tab:**
  - Simple two-row split (e.g., Cash + UPI) that validates `part1 + part2 === Grand Total` before enabling **`Confirm & Print`**.

### Aggregator Orders (Swiggy & Zomato)
- Skips Cash/UPI/Card tabs.
- Displays Platform (`Swiggy` / `Zomato`), **4-Digit Pickup Code**, Order Total, and `0% GST (Sec 9(5))`.
- Single primary button: **`Confirm & Print Aggregator Slip`** (prints Pickup Slip + KOT).

---

## 5. Secondary Screens (Inside `☰` Drawer)

All secondary screens use full-width, `1366×768`-friendly layouts with clean tables and tabs:

1. **Orders:**
   - Top filter bar: Search by Invoice # / Token # / Pickup Code + status tabs (`All` | `Running` | `Settled` | `Voided`).
   - Full-width table: Time, Token/Invoice #, Channel/Table, Items count, Total, Payment Mode, Status.
   - Clicking any row opens a **Right Slide-Over Detail Panel** showing full line items, tax breakdown, **`Reprint (DUPLICATE)`** button, and **`Void (Credit Note)`** button (requires Owner PIN + reason).
2. **Inventory:**
   - Searchable full-width table of all **98 menu items** (Category, Short Code, Item Name, Price, Stock Count, Status).
   - **1-Click `In Stock` / `Sold Out` toggle switch** per row (immediately updates the Billing grid's `SOLD OUT` state) + inline stock quantity editor.
3. **Reports:**
   - Business Date picker (respecting the `04:00 AM` cutoff).
   - Top Summary Cards: **Gross Sales**, **Net Payable GST**, **Cash / UPI / Card Split**, **Swiggy / Zomato Total**, and **Credit Notes / Voids**.
   - Action buttons: **`Print Daily Z-Report`** (80mm thermal) and **`Export CSV`**.
4. **Settings (5 Clean Tabs):**
   - `Café & GST`: Business name, address, GSTIN, FSSAI license, SAC `996331`, `04:00 AM` cutoff info.
   - `Menu Import & Photos`: Import `retro_cafeteria_menu_seed.json` / CSV (Owner PIN protected), upload/manage per-item food photos and monochrome `.bmp` receipt logo.
   - `ATPOS Printer & Status`: Live **ATPOS HL-300** Windows Spooler status indicator (Ready / Offline), exact Windows Printer Queue Name input, `Rs.` / `₹` receipt toggle, and **`Test Print Bill + KOT`** button.
   - `Backups`: Backup directory picker, last backup timestamp, and **`Run Backup Now`** button.
   - `Staff PINs`: Change Cashier PIN and Owner PIN.

---

## 6. Modals: Lock Screen, Owner PIN & Shortcuts (`?`)

### Lock Screen & Owner PIN Prompt
- **Centered Retro Card** on a warm blurred cream backdrop.
- Displays **THE RETRO CAFETERIA** logo, prompt reason (e.g., *"Enter PIN to Unlock"* or *"Owner PIN Required to Void Bill"*), and 4 masked PIN dots.
- **Dual Input:** Supports both **direct laptop keyboard typing** (`0–9`, `Backspace`, `Enter`) and a **large clickable on-screen 3×4 Numpad** (`1–9`, `Clear`, `0`, `✓`).

### Keyboard Shortcuts Modal (`?` Icon)
- Opens a clean, compact 2-column cheat sheet showing active shortcuts (`F2` Focus Search, `F4` Hold / Send KOT, `F8` Confirm Order / Pay, `Esc` Close Modal, `Arrow Keys` Navigate Grid) without cluttering the main UI.

---

## 7. Hard Guardrails & Exclusions

- **No Shortcut Badges** on main UI buttons (text-only buttons + `?` modal).
- **No Printer Status Dot** in the main top header (printer status lives inside `Settings → ATPOS Printer & Status`).
- **No Dynamic On-Screen UPI QR** in the Payment modal.
- **No Cash Drawer Kick** toggle or button anywhere in the UI.
- **No Petty-Cash / Expense Logging** screen or widget.

---

## 8. Locked Decisions (From `/grill-me` Approval)

1. **Card Payments (`CASH | UPI | CARD | AGGREGATOR_PAYOUT`):** Add `'CARD'` to SQLite `payments.method` (table rebuild migration in `connection.ts`), `PaymentMethod`, `orderService.ts`, `SalesReportDto.cardTotalPaise`, `CheckoutModal` (`Card` tab + 2-row `Split` across any 2 distinct methods of `{CASH, UPI, CARD}`), and `ReportsView`. Quick-cash buttons in `Cash` tab: `Exact | ₹100 | ₹200 | ₹500`.
2. **Veg/Non-Veg Dot & Item Food Photos:** Add `is_veg INTEGER NOT NULL DEFAULT 1` and `photo_path TEXT` to `menu_items` (plus `connection.ts` `ALTER TABLE` migration). Seed defaults tag Chicken/Egg/Non-Veg items as `is_veg = 0` (`Club Sandwich` defaults `0`), others `1`, editable in Settings. Uploaded photos copy into `<userData>/menu-photos/` and resolve via IPC data URL or `retro-media://` protocol; Photo mode falls back to retro-tinted text tiles if `photo_path` is null/missing.
3. **Line Discounts & Owner PIN:** Persist `discount_paise INTEGER NOT NULL DEFAULT 0` on `order_items` (plus `subtotal_paise` reflects gross before discount, `orders.discount_paise` = sum of line discounts + optional order discount). Keep Owner PIN required for **any** discount `> 0` (`AGENTS.md`). Keep optional order-level discount in Checkout (clamped to remaining payable).
4. **Inventory Two-Tab Split & Auth:** `Inventory` drawer tab opens for Cashiers without upfront Owner PIN and defaults to **Tab 1: `Menu Availability (98 items)`** (1-click `In Stock / Sold Out` toggle via active-staff check, plus linked stock count). **Tab 2: `Raw Stock & Valuation`** remains strictly Owner-PIN-gated (`OwnerPinModal` on demand for Cashiers, cleared when leaving Inventory).
5. **Takeaway `Hold` (`skipKot: true`):** Persist Takeaway holds in SQLite `orders` (`status = 'OPEN'`) with `skipKot: true` (zero KOT printed on Hold; KOT emits on `Confirm Order`), resumed from a `Held (N)` popover on the `Takeaway` pill.
6. **Preserved Counter & Phase 2 Features:** Keep **Move/Merge Table** + **Print Proforma** inside the 4×3 Table Popover, **Variant picker** when `has_variants === true`, optional **Packaging** + **Customer Phone/Name** (WhatsApp PDF trigger) in Checkout, **Reprint KOT / Credit Note** + **WhatsApp `WA: <STATUS>` / `Retry WA`** in Orders Slide-Over, and **WhatsApp Relay settings**, **Place of Supply / Phone / prefixes**, and **Launch Day Reset** inside the 5 Settings tabs.
7. **Keyboard Shortcuts & Search `Enter`:** Adopt `F2` Focus Search, `F4` Hold / Send KOT, `F8` Confirm Order / Pay, `Esc` Close Modal, `Arrow Keys` Grid Navigation, `Alt+1..4` Channel Switch (`Dine-In`/`Takeaway`/`Swiggy`/`Zomato`), and Search `Enter` adds **only when `filteredItems.length === 1`** (or when an arrow-focused tile is active).
8. **PIN Length & Currency:** Keep `4–8` digit PINs in `authService` (4 dot slots by default, expanding if 5–8 typed; remove hardcoded `1234 • 0000` hint from `PinLock`). UI renders `₹` everywhere; ESC/POS and PDF receipts continue using `settings.currency_symbol` (`Rs.` default).
9. **Z-Report, Printer Status & Empty Cancelled Orders:** `Print Daily Z-Report` prints 48-char 80mm totals + tender/GST/CN split + Top Items. `ATPOS Printer & Status` queries Windows Spooler on tab open + Refresh button, and `WindowsRawSpoolerTransport` uses `-EncodedCommand` + cached assembly. Cancelling the last KOT item (`newQty === 0`) sets `orders.status = 'CANCELLED'` (`table_number = NULL`) to free the table while preserving `kots` audit rows.

