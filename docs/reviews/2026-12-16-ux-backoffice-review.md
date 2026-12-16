# Back-Office UX & Functional Review — THE RETRO CAFETERIA POS (`v0.1.3` Round 1)

**Reviewer:** `@ux-backoffice` (Adversarial User-POV Review + Playwright Electron E2E)  
**Target Build:** `C:\retro\apps\pos\out` snapshotted to `C:\retro\.swarm-scratch\bo-app`  
**Isolated User Data:** `C:\retro\.swarm-scratch\backoffice-userdata` (Live DB `%APPDATA%\@retro\pos\retro-pos.sqlite` verified untouched: `12/15/2026 3:40:21 PM`, `200704` bytes)  
**Known Backlog Reference:** [2026-12-16-egm-backlog.md](file:///C:/retro/docs/reviews/2026-12-16-egm-backlog.md)

---

## 1. What an Owner Experiences Today

### What Works Well
- **First-Run Seed & Photo Assets:** Fresh launch seeds all **16 categories**, **98 menu items**, **98 menu photos** in `menu-photos/`, default PINs (Cashier `0000`, Owner `1234`), and `retro-receipt-logo.bmp` cleanly without manual setup.
- **Cashier-vs-Owner Boundaries:**
  - Cashiers (`0000`) can open **Inventory -> Menu Availability** and toggle items **In Stock / Sold Out** in one click without an Owner PIN.
  - Cashiers are gated by `OwnerPinModal` on **Raw Stock & Valuation**, **Reports**, and **Settings & Menu**.
  - Leaving any unlocked Owner view back to **Billing** immediately clears `ownerPin` in `App.tsx`, so the cashier does **not** retain Owner unlock on return.
- **Owner PIN Lockout:** Entering 8 wrong Owner PINs locks out both wrong PINs and the valid `1234` PIN for 30 seconds, then recovers cleanly after 30s.
- **Staff PIN Management:** Changing Cashier PIN (`0000` -> `2468`) immediately invalidates `0000` and unlocks with `2468`. Setting Cashier PIN equal to Owner PIN (`1234`) is blocked.
- **Rolling SQLite Backups & Restart Persistence:** **Run Backup Now** creates an atomic `.sqlite` snapshot in `backups/` (`1 -> 2` files verified), and inventory/order/report state persists across app restarts.
- **Non-Blocking Spooler Handling:** Testing **Test Print Bill + KOT** and **Print Daily Z-Report** against a nonexistent printer queue does not freeze or crash the UI.
- **Malformed Import Guards:** `importMenuFromCsv` and `importMenuFromJson` reject missing headers/invalid payloads cleanly, and `uploadMenuPhoto` rejects invalid/oversized files.

### What Confuses or Trips Up an Owner
- **Contradictory & Gross-vs-Net Totals in Daily Reports:** The first KPI card is titled **"Gross Sales (Net Direct)"** while showing the *net* figure (`₹1,840.00`), whereas the **"Cash / UPI / Card Split"** card next to it shows **gross** cash (`₹2,340.00`) without subtracting `₹500.00` of cash voids/credit notes. An owner counting the cash drawer at closing is misled by `₹500.00`.
- **False-Positive "Relay Secret Loaded" Badge:** On a fresh install with no WhatsApp Relay Secret configured, the **Café & GST** tab displays a green **`Relay Secret Loaded`** badge next to an empty secret field.
- **Thermal Receipt Logo Hidden Under Menu Tab:** **Thermal Receipt Logo (1-Bit BMP)** sits at the top of **Menu Import & Photos** instead of **ATPOS Printer & Status**.
- **No Backup Restore Flow:** The **Backups** tab lets the owner create snapshots and set retention, but offers no **Restore from Backup** button or recovery instructions if the café PC fails.
- **Generic Error Messages on PIN Lockout & PIN Collisions:** Lockout shows `"Unable to verify Owner PIN."` and duplicate staff PIN shows `"Action failed"` instead of telling the owner why it failed (tracked in backlog `m1`).
- **App Updates Shows Electron Version:** **Backups -> App Updates** displays `Current version v33.4.11` (Electron runtime) instead of `v0.1.3` (tracked in backlog `m8`).

---

## 2. Bugs & Logic Errors

### New Findings (Not in Existing Backlog)

#### BO-M1 [Major] Reports "Cash / UPI / Card Split" shows GROSS cash instead of NET cash after voids, and "Gross Sales (Net Direct)" label is contradictory
- **Repro:**
  1. Settle cash Takeaway orders totaling `₹2,340.00`.
  2. Void `₹500.00` of those cash orders via Credit Notes (`CN/26-27/0001`, `CN/26-27/0002`).
  3. Open **Reports -> Daily**.
- **Expected:** Cash/UPI/Card Split should either reflect **net** tender totals (`₹1,840.00` Cash) or clearly label itself as Gross Tender Collected alongside Net Cash-in-Drawer (`₹1,840.00`). Card 1 should be titled **Net Direct Sales** (not `Gross Sales (Net Direct)`).
- **Actual:** Card 1 reads `Gross Sales (Net Direct) ₹1840.00`, while Card 3 reads `Cash / UPI / Card Split ₹2340.00 (Cash: ₹2340.00)` with no indication that `₹500.00` was refunded/voided.
- **Code:** [ReportsView.tsx:307-357](file:///C:/retro/apps/pos/src/renderer/components/ReportsView.tsx#L307-L357)
- **Screenshot:** [12-reports-daily.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/12-reports-daily.png)

#### BO-m1 [Minor] Café & GST tab accepts invalid GSTIN / FSSAI / SAC values without format validation
- **Repro:** Open **Settings & Menu -> Café & GST**, enter `BADGSTIN` in **GSTIN**, click **Save Settings**.
- **Expected:** Reject malformed GSTIN (must match 15-char Indian GSTIN format when non-empty) before saving/printing on tax invoices.
- **Actual:** Validation passes and opens the Owner PIN confirmation modal.
- **Code:** [SettingsAndMenuView.tsx:544-565](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L544-L565)

#### BO-m2 [Minor] "Relay Secret Loaded" green badge displays when `relay_secret` is empty
- **Repro:** Fresh DB -> Owner login -> **Settings & Menu -> Café & GST** -> **WhatsApp Cloud Relay (Phase 2)**.
- **Expected:** Show `"No Secret Configured"` when `form.relay_secret` is empty.
- **Actual:** Displays green **`Relay Secret Loaded`** badge whenever `ownerSettingsStatus === 'loaded'`, even when `relay_secret` is `""`.
- **Code:** [SettingsAndMenuView.tsx:1428-1433](file:///C:/retro/apps/pos/src/renderer/components/SettingsAndMenuView.tsx#L1428-L1433)
- **Screenshot:** [06-settings-cafe.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/06-settings-cafe.png)

#### BO-m3 [Minor] Thermal Receipt Logo (1-Bit BMP) is on `Menu Import & Photos` instead of `ATPOS Printer & Status`
- **Repro:** Open **Settings & Menu -> ATPOS Printer & Status** to configure receipt header logo.
- **Expected:** Receipt BMP logo sits on the **ATPOS Printer & Status** tab with printer queue & currency symbol.
- **Actual:** Placed at the top of **Menu Import & Photos**.
- **Screenshot:** [07-settings-menu.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/07-settings-menu.png)

#### BO-m4 [Minor] Quick Add Menu Item allows creating non-variant items with `₹0.00` price across all channels
- **Repro:** In **Menu Import & Photos -> Quick Add Menu Item**, set all 4 channel prices to `0` and click **Add Menu Item**.
- **Expected:** Warn or require a positive price for non-variant items.
- **Actual:** Creates `menu_items.id = 99` with `dine_in_price_paise = 0`.
- **Screenshot:** [09-menu-media-tests.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/09-menu-media-tests.png)

---

### Confirmed Existing Backlog Items (Reproduced in Round 1)
- **B3:** Adding category `"signatures"` created a duplicate 17th category alongside `"Signatures"` ([09-menu-media-tests.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/09-menu-media-tests.png)).
- **M4:** Voided `Classic Maggi` (`25` qty, `₹1,250.00`) still ranked #1 in **Top Selling Items** ([12-reports-daily.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/12-reports-daily.png)).
- **M5:** Recording `100 kg` wastage on `20 kg` `All-Purpose Flour` drove stock to `-80 kg` ([10-inventory-negative-stock.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/10-inventory-negative-stock.png)).
- **M6:** Saving a 24-bit BMP (`test-24bit.bmp`) succeeded with `"Settings saved"` ([09-menu-media-tests.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/09-menu-media-tests.png)).
- **m1:** 9th wrong Owner PIN showed `"Unable to verify Owner PIN."` and duplicate Cashier PIN showed `"Action failed"`.
- **m8:** **App Updates** card showed `v33.4.11` instead of `v0.1.3` ([07-settings-backups.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/07-settings-backups.png)).

---

## 3. Helpful Existing Features & Ranked Gaps for a Small Café

### Helpful Existing Features
1. **Cashier Menu Availability Separation:** Letting cashiers mark items Sold Out without exposing raw ingredient costs or valuation is practical for busy shifts.
2. **4-Channel Pricing (Dine-In, Takeaway, Swiggy, Zomato):** Supports aggregator commission markups cleanly in one table.
3. **04:00 AM Business-Day Cutoff & Launch Day Reset:** Prevents midnight-hour shifts from splitting a single night's sales across two dates, and gives owners a clean way to wipe pre-launch test bills.
4. **Atomic SQLite `.backup()` with Retention Pruning:** Zero-downtime online backups without closing the POS.

### Ranked Gaps & New-Feature Suggestions
1. **In-App Backup Restore & Verification (High):** Add a **Restore from Snapshot** button (with Owner PIN + automatic pre-restore safety backup) so a non-technical owner doesn't have to manually copy `.sqlite` files in `%APPDATA%`.
2. **Stock Movement Audit History (High):** Raw Stock shows current qty, but an owner cannot see *who* recorded wastage/adjustments or *when* purchases happened without querying SQLite. Add a per-item **History** drawer.
3. **Net Cash-in-Drawer Reconciliation Card (High):** In Daily Reports/Z-Report, show **Opening Float + Net Cash Sales − Cash Refunds = Expected Cash in Drawer**.
4. **Bulk Price / Availability Editor & Menu Export (Medium):** Allow exporting the current live menu as CSV/JSON (for backup/editing in Excel) and bulk-adjusting Swiggy/Zomato percentages.
5. **Low-Stock Alert Badge in Nav Drawer (Medium):** Surface the `Low Stock Items` count on the Inventory nav item or dashboard so owners notice low ingredients before running out mid-rush.

---

## 4. Round 2 Results (`C:\retro\.swarm-scratch\backoffice-out-r2`)

**Test Environment:** Fresh snapshot of `C:\retro\apps\pos\out` into `C:\retro\.swarm-scratch\backoffice-out-r2` with isolated `C:\retro\.swarm-scratch\backoffice-userdata-r2`. Live DB `%APPDATA%\@retro\pos\retro-pos.sqlite` remained untouched (`12/15/2026 3:40:21 PM`, `200704` bytes).

### Fixed & Verified in Round 2
- **BO-M1 (Fixed):** Daily Reports Card 1 now reads **`Net Direct Sales`** (`₹218.00`), and Card 3 now reads **`Gross Tender Collected`** (`₹468.00`) with **`Net Direct (after CN): ₹218.00`** clearly shown beneath ([r2-05-reports-daily.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-05-reports-daily.png)).
- **BO-m1 (Fixed):** Entering `BADGSTIN` in **Café & GST -> GSTIN** now blocks save with `GSTIN must be a valid 15-character Indian GSTIN (e.g., 27ABCDE1234F1Z5).`.
- **BO-m2 (Fixed):** Fresh DB with empty `relay_secret` now shows **`No Secret Configured`** instead of `Relay Secret Loaded` ([r2-01-settings-cafe.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-01-settings-cafe.png)).
- **BO-m3 (Fixed):** **Thermal Receipt Logo (1-Bit BMP)** moved to **ATPOS Printer & Status** tab and removed from **Menu Import & Photos** ([r2-02-printer-tab.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-02-printer-tab.png)).
- **B3 (Fixed):** Quick Add Category `"signatures"` is rejected (`CATEGORY_ALREADY_EXISTS: signatures`); category count remains `16`.
- **M4 (Fixed):** Voided `Classic Maggi` (`CN/26-27/0001`) is excluded from **Top Selling Items**; only non-voided `Classic Veg Burger` (2) and `Chicken Popcorn` (1) appear ([r2-05-reports-daily.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-05-reports-daily.png)).
- **M5 (Fixed):** Recording `100 kg` Wastage on `15 kg` `All-Purpose Flour` is blocked with `Not enough stock is available for this deduction.`.

### Not Fixed / Caveats Observed in Round 2
- **BO-m4 (Not Fixed):** Quick Add Menu Item still allows creating a non-variant item with `0` across all 4 channel prices (`menu_items.id = 99`, `dine_in_price_paise = 0`).
- **M6 (Partial / Text Input Bypass):** Typing/saving a 24-bit BMP path (`test-24bit.bmp`) into the **1-Bit Monochrome BMP Logo Path** field still succeeds with `Settings saved` ([r2-02-printer-tab.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-02-printer-tab.png)).
- **m1 (Partial):** `auth:updateStaffPin` throws `PIN_ALREADY_IN_USE`, but `OwnerPinModal` still displays generic `"Action failed"` instead of a human-readable duplicate-PIN message.
- **m8 (Unpackaged Caveat):** When launched unpackaged via `electron.exe out/main/index.js`, **App Updates** still displays `v33.4.11` (Electron runtime version) ([r2-03-backups-tab.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r2-03-backups-tab.png)).

### Regression Sweep
- No new regressions found across first-run seed (16 categories, 98 items, 98 photos), Owner PIN gating, Cashier-vs-Owner boundaries, and non-blocking printer error handling.

---

## 5. Round 3 Follow-Up (`C:\retro\.swarm-scratch\backoffice-out-r3`)

**Test Environment:** Fresh snapshot of `C:\retro\apps\pos\out` (Batch 6 `4bcc306`) into `C:\retro\.swarm-scratch\backoffice-out-r3` with isolated `C:\retro\.swarm-scratch\backoffice-userdata-r3`. Live DB `%APPDATA%\@retro\pos\retro-pos.sqlite` remained untouched (`12/15/2026 3:40:21 PM`, `200704` bytes).

- **BO-m4 (Fixed):** Quick Add Menu Item with `0` across all 4 channel prices is now blocked client-side (before Owner PIN modal) with `Enter at least one positive price for non-variant items.` ([r3-03-bom4-zeroprice.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r3-03-bom4-zeroprice.png)).
- **M6 (Fixed):** Typing/saving a 24-bit BMP (`test-24bit.bmp`) in **1-Bit Monochrome BMP Logo Path** is now rejected with `Logo must be an existing uncompressed 1-bit monochrome (.bmp) file (max 576px wide).` ([r3-01-m6-bmp.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r3-01-m6-bmp.png)).
- **m1 (Fixed):** Updating Cashier PIN to `1234` (Owner's PIN) now shows `That PIN is already assigned to another active staff account. Choose a different PIN.` inside `OwnerPinModal` ([r3-02-m1-duppin.png](file:///C:/Users/kirub/.gemini/antigravity/brain/bd25c3d0-0fa0-4b99-b8ac-daae05c41399/screens/r3-02-m1-duppin.png)).


