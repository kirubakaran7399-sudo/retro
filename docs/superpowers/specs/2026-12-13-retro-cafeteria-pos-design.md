# The Retro Cafeteria — Finalized MVP POS Design Document

**Date:** 2026-12-13
**Status:** Finalized (Ready for Phase 1 & Phase 2 Planning)
**Workspace:** `/mnt/c/Users/acer/THE RETRO CAFETERIA`

---

## 1. Intent & Why

The Retro Cafeteria currently faces counter bottlenecks: slow manual billing, kitchen order errors, lack of visibility across Dine-In / Takeaway / Swiggy / Zomato sales, untracked stock quantities and valuation, and manual bill sharing.

This project delivers an **offline-first Windows Desktop POS** in two strict build phases:
- **Phase 1 (Build & Verify First):** Complete offline Windows Desktop POS (Electron + React + TypeScript + SQLite WAL), keyboard-driven counter checkout (<5s), 16-category/95-item menu with variants & paid add-ons, ATPOS HL-300 80mm thermal printing via Windows Raw Print Spooler, 5% GST & Section 9(5) aggregator accounting, Credit Notes on void, stock valuation, rolling `.backup()` backups, and Daily/Monthly reports.
- **Phase 2 (Wire Up After Phase 1 Passes):** Cloud Relay (`apps/relay`) + `pdfBuilder.ts` + `whatsappService.ts` automated WhatsApp PDF receipt delivery using the `whatsapp_outbox` table and customer data captured in Phase 1.

---

## 2. Constraints & Operational Rules

- **Counter Hardware:** Windows 10/11 PC with **keyboard + mouse** (no touchscreen), **ATPOS HL-300** 80mm USB thermal printer via **Windows Raw Print Spooler API** (no Zadig/WinUSB driver replacement), physical UPI counter standee (no on-screen UPI QR), **no cash drawer** (no RJ11 kick), **no petty-cash/expense logging**.
- **Tax & Compliance:** Regular 5% GST registered (`SAC 996331`). Menu prices are **5% GST-inclusive** (2.5% CGST + 2.5% SGST, ₹1 round-off). Receipt header includes **GSTIN**, **FSSAI License Number**, **SAC Code (`996331`)**, and **Place of Supply**.
- **Menu Scope:** 16 categories / 95 items (all 5% GST), supporting **Item Variants** (e.g., Veg / Non-Veg), **Paid Add-Ons** (e.g., Extra Cheese +₹20), and quick kitchen note tags + split-line notes. Seeded via a **JSON/CSV Menu Importer** + realistic placeholder seed until the client drops in their 95-item file and monochrome logo.
- **Business Day Cutoff:** Configurable (default **`04:00 AM`**). Orders placed before 04:00 AM belong to the previous calendar day's `business_date` for **Daily Tokens**, **Daily/Monthly Reports**, and **Financial Year** (`Apr 1 – Mar 31`).
- **Dine-In & Aggregator Rules:**
  - **Dine-In (`T1`–`T12`):** Both Pay-First Counter Tokens and Open Table Tabs (hold, incremental KOTs, move/merge tables, Proforma Draft Bill before settlement).
  - **Takeaway:** Pay-First by default, plus optional `OPEN` hold-by-token.
  - **Swiggy / Zomato:** Takeaway/Delivery only, 4-digit **external rider pickup code** (`external_aggregator_id`) printed prominently on KOT & Aggregator Order Slip, optional **Packaging / Adjustment** field, settled immediately under `AGGREGATOR_PAYOUT` (`gst_liability = 'AGGREGATOR_SEC_9_5'`, excluded from restaurant payable 5% GST, uses separate `AGG/26-27/xxxx` sequence).
- **Voiding & Launch Reset:**
  - Settled bills require **Owner PIN + reason**, assign sequential **Credit Note** (`CN/26-27/0001`), optionally print a **Credit Note slip**, and offer *"Restore stock to inventory?"* checkbox.
  - Owner-only **"Reset Test Orders for Launch Day"** wipes test orders, KOTs, payments, credit notes, outbox rows, and resets invoice/token/KOT/CN counters to `0` (`0001` next) while **preserving menu, settings, staff PINs, and stock quantities**.
- **ATPOS HL-300 Printing:** 48-char Font A layout, cached 1-bit monochrome bitmap logo + bold header, default `Rs.` symbol (toggleable to `₹` + 1-click **Test Print Bill + KOT**), KOT for every item across all categories, auto-cut between Bill and KOT, `*** DUPLICATE ***` watermark on reprints, 5-second non-blocking timeout + "Retry Print" toast.
- **Staff & Backups:** 1 Owner PIN + 1 shared Cashier PIN; inline Owner PIN elevation for discounts, post-KOT item cancellations (`CANCEL KOT` slip), voids, menu/stock edits, and reports without logging out the Cashier. Daily rolling SQLite backups (`better-sqlite3` `.backup()`, 14–30 retained) to a user-selected local folder.

---

## 3. System Architecture & Monorepo Layout

- `apps/pos/` — Phase 1 Electron + React + Vite + Tailwind + `better-sqlite3` (WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`).
- `apps/relay/` — Phase 2 lightweight TypeScript HTTP relay (`POST /relay/whatsapp/send-pdf`, `GET /health`).
- `packages/shared/` — Shared TypeScript types, GST/business-date math helpers, and relay contract.

---

## 4. Finalized SQLite Schema (Phase 1 Foundation + Phase 2 Outbox Ready)

- `staff_users (id, name, role ['OWNER'|'CASHIER'], pin_hash, is_active, created_at)`
- `settings (key PK, value)` — restaurant_name, address, phone, gstin, fssai_license, sac_code (`996331`), place_of_supply, invoice_prefix (`RC`), credit_note_prefix (`CN`), aggregator_prefix (`AGG`), business_day_cutoff_hour (`4`), printer_name (`ATPOS HL-300`), currency_symbol (`Rs.`), logo_path, backup_dir, backup_retention_days (`30`), relay_url, relay_secret, whatsapp_template_name
- `categories (id, name UNIQUE, sort_order, is_active)`
- `menu_items (id, category_id FK, name, short_code, has_variants, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, stock_item_id FK nullable, is_available, sort_order, created_at)`
- `menu_item_variants (id, menu_item_id FK, name, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, stock_item_id FK nullable, sort_order, is_active)`
- `addons (id, name UNIQUE, price_paise, stock_item_id FK nullable, is_global, is_active, sort_order)`
- `menu_item_addons (menu_item_id FK, addon_id FK, PRIMARY KEY)`
- `inventory_items (id, name UNIQUE, unit ['pcs'|'kg'|'g'|'L'|'ml'], current_qty, unit_cost_paise, low_stock_threshold, tracking_mode ['AUTO_SALE'|'MANUAL'], is_active, updated_at)`
- `stock_movements (id, inventory_item_id FK, movement_type ['PURCHASE'|'SALE_DEDUCTION'|'WASTAGE'|'ADJUSTMENT'|'VOID_RESTORE'], qty_delta, unit_cost_paise, reference_order_id FK nullable, note, staff_id FK, created_at)`
- `customers (id, name, phone_e164 UNIQUE, created_at, updated_at)`
- `orders (id, channel ['DINE_IN'|'TAKEAWAY'|'SWIGGY'|'ZOMATO'], order_mode ['COUNTER_PAY'|'TABLE_TAB'|'AGGREGATOR'], table_number, external_aggregator_id, status ['OPEN'|'SETTLED'|'VOIDED'], gst_liability ['RESTAURANT_5PCT'|'AGGREGATOR_SEC_9_5'], business_date, daily_token, invoice_number UNIQUE, fy_code, customer_id FK nullable, subtotal_paise, packaging_paise, discount_paise, discount_approved_by_staff_id FK nullable, taxable_paise, cgst_paise, sgst_paise, round_off_paise, total_paise, created_by_staff_id FK, settled_by_staff_id FK nullable, created_at, settled_at)`
- `order_items (id, order_id FK, menu_item_id FK, variant_id FK nullable, item_name_snapshot, qty, base_unit_price_paise, addons_unit_total_paise, unit_price_paise, line_total_paise, kot_printed_qty, notes)`
- `order_item_addons (id, order_item_id FK, addon_id FK, addon_name_snapshot, price_paise, qty_per_item)`
- `credit_notes (id, credit_note_number UNIQUE, fy_code, business_date, original_order_id FK UNIQUE, original_invoice_number, amount_paise, taxable_paise, cgst_paise, sgst_paise, reason, restore_stock, approved_by_staff_id FK, created_at)`
- `kots (id, order_id FK, kot_number_daily, business_date, kot_type ['ORDER'|'CANCEL'], cancel_reason, approved_by_staff_id FK nullable, items_json, printed_at)`
- `payments (id, order_id FK, method ['CASH'|'UPI'|'AGGREGATOR_PAYOUT'], amount_paise, cash_tendered_paise, reference, created_at)`
- `whatsapp_outbox (id, order_id FK, phone_e164, pdf_path, status ['PENDING'|'PROCESSING'|'SENT'|'FAILED'|'SKIPPED'], retry_count, next_retry_at, last_error, provider_message_id, created_at, sent_at)`
- `counters (counter_key PK, last_value)`

---

## 5. Money & Business-Date Formulas

- **Business Date (`business_date`):** Given local timestamp `ts` and `cutoffHour` (default `4`), if `ts.hour < cutoffHour`, `business_date = calendarDate(ts - 1 day)`, else `calendarDate(ts)`. Drives `daily_token`, `kot_number_daily`, `fy_code`, and Daily/Monthly reports.
- **Direct 5% GST-Inclusive Math (`RESTAURANT_5PCT`):**
  1. `gross_paise = Math.max(0, subtotal_paise + packaging_paise - discount_paise)`
  2. `taxable_paise = Math.round((gross_paise * 100) / 105)`
  3. `total_gst_paise = gross_paise - taxable_paise`
  4. `cgst_paise = Math.floor(total_gst_paise / 2)`
  5. `sgst_paise = total_gst_paise - cgst_paise`
  6. `total_paise = Math.round(gross_paise / 100) * 100`
  7. `round_off_paise = total_paise - gross_paise`
  - **Invariant:** `taxable_paise + cgst_paise + sgst_paise + round_off_paise === total_paise`.
- **Aggregator Math (`AGGREGATOR_SEC_9_5`):**
  1. `gross_paise = Math.max(0, subtotal_paise + packaging_paise - discount_paise)`
  2. `total_paise = Math.round(gross_paise / 100) * 100`
  3. `round_off_paise = total_paise - gross_paise`
  4. `taxable_paise = gross_paise`, `cgst_paise = 0`, `sgst_paise = 0` (preserving `taxable_paise + cgst_paise + sgst_paise + round_off_paise === total_paise`).
