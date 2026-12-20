import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhatsappOutboxItem } from '@retro/shared';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { settleOrder, voidOrderWithCreditNote } from '../services/orderService';
import { getRestaurantSettings } from '../services/posQueryService';
import {
  BACKOFF_DELAYS_MS,
  processOutboxOnce,
  recoverStaleProcessing,
  retryOutboxItem,
} from '../services/whatsappService';

const openDbs: Database.Database[] = [];
const tempDirs: string[] = [];

function setupEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-wa-test-'));
  tempDirs.push(dir);
  const db = openDatabase(path.join(dir, 'pos.sqlite'));
  openDbs.push(db);
  seedDefaultsIfEmpty(db);

  db.prepare(`UPDATE settings SET value = 'https://relay.example.com' WHERE key = 'relay_url'`).run();
  db.prepare(`UPDATE settings SET value = 'secret-123' WHERE key = 'relay_secret'`).run();

  const item = db
    .prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE has_variants = 0 LIMIT 1`)
    .get() as { id: number; dine_in_price_paise: number };

  const settled = settleOrder(db, {
    channel: 'TAKEAWAY',
    orderMode: 'COUNTER_PAY',
    staffId: 2,
    items: [{ menuItemId: item.id, qty: 1 }],
    payments: [{ method: 'UPI', amountPaise: Math.round(item.dine_in_price_paise / 100) * 100 }],
    customerPhone: '9876543210',
    customerName: 'Karthik',
  });

  return {
    db,
    outDir: path.join(dir, 'receipts'),
    settled,
    outboxId: settled.outboxItem!.id,
    settings: getRestaurantSettings(db),
  };
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('whatsappService outbox worker', () => {
  it('recovers stale PROCESSING rows back to PENDING on startup', () => {
    const { db, outboxId } = setupEnv();
    db.prepare(`UPDATE whatsapp_outbox SET status = 'PROCESSING' WHERE id = ?`).run(outboxId);

    const recovered = recoverStaleProcessing(db);
    expect(recovered).toBe(1);

    const row = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
    expect(row.status).toBe('PENDING');
  });

  it('applies exponential backoff (10s -> 30s -> 2m -> 10m -> 30m) on failure and marks FAILED at attempt 10', async () => {
    const { db, outDir, outboxId, settings } = setupEnv();
    const failingFetch = vi.fn(async () => new Response('Relay down', { status: 500 }));
    const baseMs = Date.parse('2026-12-14T10:00:00.000Z');

    expect(BACKOFF_DELAYS_MS).toEqual([10_000, 30_000, 120_000, 600_000, 1_800_000]);

    let cursorMs = baseMs;
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      await processOutboxOnce(db, settings, outDir, failingFetch as unknown as typeof fetch, new Date(cursorMs));
      const row = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
      expect(row.status).toBe('PENDING');
      expect(row.retry_count).toBe(attempt);
      expect(row.last_error).toContain('500');

      const expectedDelay = BACKOFF_DELAYS_MS[Math.min(attempt - 1, BACKOFF_DELAYS_MS.length - 1)];
      expect(Date.parse(row.next_retry_at!)).toBe(cursorMs + expectedDelay);

      // Should NOT re-attempt before next_retry_at
      const callsBefore = failingFetch.mock.calls.length;
      await processOutboxOnce(
        db,
        settings,
        outDir,
        failingFetch as unknown as typeof fetch,
        new Date(cursorMs + expectedDelay - 1),
      );
      expect(failingFetch.mock.calls.length).toBe(callsBefore);

      cursorMs += expectedDelay;
    }

    // 10th failure marks row FAILED
    await processOutboxOnce(db, settings, outDir, failingFetch as unknown as typeof fetch, new Date(cursorMs));
    const failedRow = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
    expect(failedRow.status).toBe('FAILED');
    expect(failedRow.retry_count).toBe(10);
    expect(failedRow.next_retry_at).toBeNull();
  });

  it('auto-regenerates missing PDF before uploading and transitions to SENT only with messageId', async () => {
    const { db, outDir, outboxId, settings } = setupEnv();
    const missingPdfPath = path.join(outDir, 'deleted.pdf');
    db.prepare(`UPDATE whatsapp_outbox SET pdf_path = ? WHERE id = ?`).run(missingPdfPath, outboxId);

    // First response: 200 without messageId must NOT mark SENT
    const badJsonFetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const t0 = new Date('2026-12-14T10:00:00.000Z');
    await processOutboxOnce(db, settings, outDir, badJsonFetch as unknown as typeof fetch, t0);
    const afterBad = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
    expect(afterBad.status).toBe('PENDING');
    expect(afterBad.retry_count).toBe(1);
    expect(afterBad.pdf_path).toBeTruthy();
    expect(fs.existsSync(afterBad.pdf_path!)).toBe(true);
    expect(fs.readFileSync(afterBad.pdf_path!).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Second response: valid messageId marks SENT
    const okFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(((init?.headers ?? {}) as Record<string, string>)['X-Relay-Secret']).toBe('secret-123');
      expect(init?.body).toBeInstanceOf(FormData);
      return new Response(JSON.stringify({ ok: true, messageId: 'wamid.delivered.1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const t1 = new Date('2026-12-14T10:00:15.000Z');
    await processOutboxOnce(db, settings, outDir, okFetch as unknown as typeof fetch, t1);
    const sentRow = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
    expect(sentRow.status).toBe('SENT');
    expect(sentRow.provider_message_id).toBe('wamid.delivered.1');
    expect(sentRow.sent_at).toBe(t1.toISOString());
    expect(sentRow.last_error).toBeNull();
  });

  it('skips voided orders without hitting relay and supports manual retry for FAILED rows', async () => {
    const { db, outDir, settled, outboxId, settings } = setupEnv();

    // Mark FAILED and reset via retryOutboxItem
    db.prepare(`UPDATE whatsapp_outbox SET status = 'FAILED', retry_count = 10, last_error = 'Down' WHERE id = ?`).run(
      outboxId,
    );
    const retried = retryOutboxItem(db, outboxId);
    expect(retried.status).toBe('PENDING');
    expect(retried.retry_count).toBe(0);
    expect(retried.last_error).toBeNull();

    // Void order -> worker marks SKIPPED
    voidOrderWithCreditNote(db, settled.order.id, 'Customer cancelled', false, '1234');
    const fetchMock = vi.fn();
    await processOutboxOnce(db, settings, outDir, fetchMock as unknown as typeof fetch);

    const skipped = db.prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`).get(outboxId) as WhatsappOutboxItem;
    expect(skipped.status).toBe('SKIPPED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects retryOutboxItem for SKIPPED, VOIDED, CANCELLED, and AGGREGATOR_SEC_9_5 orders', () => {
    const { db, settled, outboxId } = setupEnv();

    // SKIPPED outbox row -> OUTBOX_NOT_APPLICABLE
    db.prepare(`UPDATE whatsapp_outbox SET status = 'SKIPPED' WHERE id = ?`).run(outboxId);
    expect(() => retryOutboxItem(db, outboxId)).toThrow('OUTBOX_NOT_APPLICABLE');

    // FAILED outbox row on VOIDED order -> OUTBOX_ORDER_VOIDED
    db.prepare(`UPDATE whatsapp_outbox SET status = 'FAILED' WHERE id = ?`).run(outboxId);
    voidOrderWithCreditNote(db, settled.order.id, 'Customer cancelled', false, '1234');
    expect(() => retryOutboxItem(db, outboxId)).toThrow('OUTBOX_ORDER_VOIDED');

    // FAILED outbox row on CANCELLED order -> OUTBOX_NOT_APPLICABLE
    const cancelEnv = setupEnv();
    cancelEnv.db.prepare(`UPDATE orders SET status = 'CANCELLED' WHERE id = ?`).run(cancelEnv.settled.order.id);
    cancelEnv.db.prepare(`UPDATE whatsapp_outbox SET status = 'FAILED' WHERE id = ?`).run(cancelEnv.outboxId);
    expect(() => retryOutboxItem(cancelEnv.db, cancelEnv.outboxId)).toThrow('OUTBOX_NOT_APPLICABLE');

    // FAILED outbox row on AGGREGATOR_SEC_9_5 order -> OUTBOX_NOT_APPLICABLE
    const aggEnv = setupEnv();
    aggEnv.db
      .prepare(`UPDATE orders SET gst_liability = 'AGGREGATOR_SEC_9_5' WHERE id = ?`)
      .run(aggEnv.settled.order.id);
    aggEnv.db.prepare(`UPDATE whatsapp_outbox SET status = 'FAILED' WHERE id = ?`).run(aggEnv.outboxId);
    expect(() => retryOutboxItem(aggEnv.db, aggEnv.outboxId)).toThrow('OUTBOX_NOT_APPLICABLE');
  });
});
