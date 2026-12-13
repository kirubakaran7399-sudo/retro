# Phase 2: Cloud Relay & Automated WhatsApp PDF Receipt Delivery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire automated WhatsApp PDF receipt delivery onto the verified Phase 1 POS using `pdfBuilder.ts`, `whatsappService.ts` (consuming the Phase 1 `whatsapp_outbox` table), and `apps/relay` (`POST /relay/whatsapp/send-pdf` → WhatsApp Cloud API).

**Architecture:** `pdfBuilder.ts` generates a branded receipt PDF locally into `<appUserData>/receipts/`, `whatsappService.ts` polls `whatsapp_outbox` with exponential backoff and crash recovery, and `apps/relay` (stateless TypeScript HTTP service) authenticates `X-Relay-Secret`, uploads the PDF to WhatsApp Graph API `/media`, and dispatches the approved Utility template to `/messages`.

**Tech Stack:** TypeScript, `pdfkit` (PDF generation), `undici` / `fetch` (`FormData`), Hono or Express (`apps/relay`), Vitest (mocked Graph API & offline retry tests).

**Spec:** [2026-12-13-retro-cafeteria-pos-design.md](file:///mnt/c/Users/acer/THE%20RETRO%20CAFETERIA/docs/superpowers/specs/2026-12-13-retro-cafeteria-pos-design.md)
**Prerequisite:** Phase 1 ([2026-12-13-phase1-desktop-pos.md](file:///mnt/c/Users/acer/THE%20RETRO%20CAFETERIA/docs/superpowers/plans/2026-12-13-phase1-desktop-pos.md)) must pass all tests and ATPOS HL-300 hardware verification first.

## Global Constraints

- Meta WhatsApp Cloud API secrets (`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`) live strictly on `apps/relay` (never bundled in `apps/pos`).
- `apps/pos` authenticates to `apps/relay` using `X-Relay-Secret` configured in `settings`.
- Network/Relay failures must never block Phase 1 checkout; `whatsapp_outbox` retries asynchronously (`10s → 30s → 2m → 10m → 30m`, max 10 attempts → `FAILED` + manual Retry button).
- On POS startup, any stale `PROCESSING` outbox rows (e.g., from power cut mid-upload) reset to `PENDING`.

## Review Focus

1. **Power cut during upload (`PROCESSING` stuck state):** Startup recovery resets `status = 'PROCESSING'` back to `'PENDING'` so no queued customer bill is stranded forever.
2. **Duplicate WhatsApp sends on timeout:** Only mark `SENT` after HTTP 200 `{ messageId }` from Relay; store `provider_message_id` for audit.
3. **Missing or deleted local PDF before retry:** If `pdf_path` is missing on retry, `whatsappService.ts` regenerates the PDF from the SQLite order record via `pdfBuilder.ts` before uploading.
4. **Unauthorized Relay access:** Requests missing or mismatching `X-Relay-Secret` return `401 Unauthorized` before touching WhatsApp Graph API.
5. **Aggregator orders (`SWIGGY` / `ZOMATO`):** Aggregator orders have no direct customer phone captured at counter and do not enqueue WhatsApp Tax Invoices.

---

## File Structure

- `apps/pos/src/main/services/pdfBuilder.ts` — Generates branded PDF receipt (`GSTIN`, `FSSAI`, `SAC 996331`, variants/add-ons, 2.5% CGST + 2.5% SGST, round-off, payment split).
- `apps/pos/src/main/services/whatsappService.ts` — Outbox worker (`recoverStaleProcessing()`, `processOutboxOnce()`, backoff scheduler, manual retry trigger).
- `apps/relay/package.json`, `apps/relay/src/index.ts`, `apps/relay/src/whatsappClient.ts` — Cloud Relay `POST /relay/whatsapp/send-pdf` + `GET /health`.
- `apps/pos/src/main/__tests__/whatsappOutbox.test.ts` & `apps/relay/src/__tests__/relay.test.ts`.

---

### Task 1: Local PDF Receipt Generator (`pdfBuilder.ts`)

**Files:**
- Create: `apps/pos/src/main/services/pdfBuilder.ts`
- Test: `apps/pos/src/main/__tests__/pdfBuilder.test.ts`

**Interfaces:**
- Consumes: `SettledOrderResult`, `RestaurantSettings`.
- Produces: `buildReceiptPdf(order: SettledOrderResult, settings: RestaurantSettings, outDir: string): Promise<string>` (returns absolute PDF file path).

- [ ] **Step 1: Write failing test verifying PDF header (`%PDF-`) and non-empty file created for order with variants & add-ons**
- [ ] **Step 2: Run test to verify fail** (`npm --workspace=@retro/pos test -- pdfBuilder.test.ts`)
- [ ] **Step 3: Implement `pdfBuilder.ts` using `pdfkit`**
- [ ] **Step 4: Run test to verify pass**
- [ ] **Step 5: Commit** (`feat(phase2): add pdfBuilder for local receipt PDFs`)

---

### Task 2: Cloud Relay (`apps/relay`) — `/relay/whatsapp/send-pdf`

**Files:**
- Create: `apps/relay/package.json`, `apps/relay/tsconfig.json`, `apps/relay/src/whatsappClient.ts`, `apps/relay/src/index.ts`
- Test: `apps/relay/src/__tests__/relay.test.ts`

**Interfaces:**
- Produces: `POST /relay/whatsapp/send-pdf` (`multipart/form-data`: `pdf`, `phone`, `customerName`, `invoiceNumber`, `totalFormatted`, `restaurantName`, header `X-Relay-Secret`) → `200 { ok: true, messageId: string }`.

- [ ] **Step 1: Write failing tests for 401 secret rejection, PDF upload to mocked Graph `/media`, and Utility template dispatch to `/messages`**
- [ ] **Step 2: Run test to verify fail** (`npm --workspace=@retro/relay test`)
- [ ] **Step 3: Implement `whatsappClient.ts` and `index.ts`**
- [ ] **Step 4: Run test to verify pass**
- [ ] **Step 5: Commit** (`feat(phase2): implement WhatsApp Cloud Relay service`)

---

### Task 3: Outbox Worker (`whatsappService.ts`), Retry Backoff & POS Integration

**Files:**
- Create: `apps/pos/src/main/services/whatsappService.ts`
- Modify: `apps/pos/src/main/services/orderService.ts`, `apps/pos/src/main/ipc/handlers.ts`, `apps/pos/src/renderer/OrdersHistory.tsx`
- Test: `apps/pos/src/main/__tests__/whatsappOutbox.test.ts`

**Interfaces:**
- Consumes: `buildReceiptPdf`, `whatsapp_outbox` SQLite table.
- Produces: `startWhatsappWorker(db, settings, outDir)`, `processOutboxOnce(db, settings, fetcher)`, `retryOutboxItem(db, outboxId)`.

- [ ] **Step 1: Write failing tests for offline 500/network failure backoff (`10s → 30s → 2m...`), stale `PROCESSING` startup recovery, `FAILED` at retry 10, PDF auto-regeneration if missing, and `SENT` transition**
- [ ] **Step 2: Run test to verify fail** (`npm --workspace=@retro/pos test -- whatsappOutbox.test.ts`)
- [ ] **Step 3: Implement `whatsappService.ts`, wire `pdfBuilder.ts` on checkout, and enable manual Retry button in `OrdersHistory`**
- [ ] **Step 4: Run full workspace tests (`npm test`)** → Expected: all Phase 1 + Phase 2 tests PASS.
- [ ] **Step 5: End-to-End UAT with approved Meta Utility template** (checkout with test phone online + offline-then-reconnect verification).
- [ ] **Step 6: Commit** (`feat(phase2): wire whatsappService outbox worker and PDF delivery`)
