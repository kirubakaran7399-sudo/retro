import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { formatCurrency, type RestaurantSettings, type WhatsappOutboxItem } from '@retro/shared';
import { buildReceiptPdf } from './pdfBuilder';
import { getOrderById, getRestaurantSettings } from './posQueryService';

export const BACKOFF_DELAYS_MS = [10_000, 30_000, 120_000, 600_000, 1_800_000] as const;
export const MAX_RETRY_ATTEMPTS = 10;

export function recoverStaleProcessing(db: Database.Database): number {
  const res = db
    .prepare(`UPDATE whatsapp_outbox SET status = 'PENDING' WHERE status = 'PROCESSING'`)
    .run();
  return res.changes;
}

export function retryOutboxItem(db: Database.Database, outboxId: number): WhatsappOutboxItem {
  const existing = db
    .prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`)
    .get(outboxId) as WhatsappOutboxItem | undefined;
  if (!existing) {
    throw new Error(`OUTBOX_NOT_FOUND: ${outboxId}`);
  }
  if (existing.status === 'SENT') {
    throw new Error('OUTBOX_ALREADY_SENT');
  }
  if (existing.status === 'PROCESSING') {
    throw new Error('OUTBOX_PROCESSING');
  }
  if (existing.status === 'SKIPPED') {
    throw new Error('OUTBOX_NOT_APPLICABLE');
  }

  const order = db
    .prepare(`SELECT status, gst_liability FROM orders WHERE id = ?`)
    .get(existing.order_id) as { status: string; gst_liability: string } | undefined;
  if (!order || order.status === 'VOIDED') {
    throw new Error('OUTBOX_ORDER_VOIDED');
  }
  if (order.status !== 'SETTLED' || order.gst_liability === 'AGGREGATOR_SEC_9_5') {
    throw new Error('OUTBOX_NOT_APPLICABLE');
  }

  return db
    .prepare(
      `UPDATE whatsapp_outbox
       SET status = 'PENDING', retry_count = 0, next_retry_at = NULL, last_error = NULL
       WHERE id = ?
       RETURNING *`,
    )
    .get(outboxId) as WhatsappOutboxItem;
}

function recordFailure(
  db: Database.Database,
  row: WhatsappOutboxItem,
  errorMessage: string,
  now: Date,
): void {
  const nextCount = row.retry_count + 1;
  if (nextCount >= MAX_RETRY_ATTEMPTS) {
    db.prepare(
      `UPDATE whatsapp_outbox
       SET status = 'FAILED', retry_count = ?, next_retry_at = NULL, last_error = ?
       WHERE id = ?`,
    ).run(nextCount, errorMessage, row.id);
    return;
  }

  const delayMs = BACKOFF_DELAYS_MS[Math.min(nextCount - 1, BACKOFF_DELAYS_MS.length - 1)];
  const nextRetryAt = new Date(now.getTime() + delayMs).toISOString();
  db.prepare(
    `UPDATE whatsapp_outbox
     SET status = 'PENDING', retry_count = ?, next_retry_at = ?, last_error = ?
     WHERE id = ?`,
  ).run(nextCount, nextRetryAt, errorMessage, row.id);
}

export async function processOutboxOnce(
  db: Database.Database,
  settings: RestaurantSettings,
  outDir: string,
  fetcher: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<number> {
  const relayUrl = settings.relay_url.trim().replace(/\/+$/, '');
  const relaySecret = settings.relay_secret.trim();
  if (!relayUrl || !relaySecret) {
    return 0;
  }

  const nowIso = now.toISOString();
  const dueRows = db
    .prepare(
      `SELECT * FROM whatsapp_outbox
       WHERE status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ORDER BY id ASC
       LIMIT 10`,
    )
    .all(nowIso) as WhatsappOutboxItem[];

  let processed = 0;
  const claimStmt = db.prepare(
    `UPDATE whatsapp_outbox SET status = 'PROCESSING' WHERE id = ? AND status = 'PENDING'`,
  );

  for (const row of dueRows) {
    const claim = claimStmt.run(row.id);
    if (claim.changes === 0) continue;
    processed += 1;

    try {
      const order = getOrderById(db, row.order_id);
      if (!order || order.status === 'VOIDED' || order.gst_liability === 'AGGREGATOR_SEC_9_5') {
        db.prepare(`UPDATE whatsapp_outbox SET status = 'SKIPPED', next_retry_at = NULL WHERE id = ?`).run(
          row.id,
        );
        continue;
      }

      let pdfPath = row.pdf_path;
      if (!pdfPath || !fs.existsSync(pdfPath)) {
        pdfPath = await buildReceiptPdf(order, settings, outDir);
        db.prepare(`UPDATE whatsapp_outbox SET pdf_path = ? WHERE id = ?`).run(pdfPath, row.id);
      }

      const pdfBytes = fs.readFileSync(pdfPath);
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);

      const form = new FormData();
      form.append('pdf', new Blob([copy], { type: 'application/pdf' }), path.basename(pdfPath));
      form.append('phone', row.phone_e164);
      form.append('customerName', order.customer?.name?.trim() || 'Customer');
      form.append('invoiceNumber', order.invoice_number ?? `ORD-${order.id}`);
      form.append('totalFormatted', formatCurrency(order.total_paise, settings.currency_symbol || 'Rs.'));
      form.append('restaurantName', settings.restaurant_name);

      const res = await fetcher(`${relayUrl}/relay/whatsapp/send-pdf`, {
        method: 'POST',
        headers: {
          'X-Relay-Secret': relaySecret,
        },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(`Relay HTTP ${res.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ''}`);
      }

      const json = (await res.json()) as { ok?: boolean; messageId?: unknown; error?: string };
      if (!json.ok || typeof json.messageId !== 'string' || !json.messageId.trim()) {
        throw new Error(json.error || 'Relay response missing messageId');
      }

      db.prepare(
        `UPDATE whatsapp_outbox
         SET status = 'SENT', provider_message_id = ?, sent_at = ?, last_error = NULL, next_retry_at = NULL
         WHERE id = ?`,
      ).run(json.messageId.trim(), now.toISOString(), row.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordFailure(db, row, msg, now);
    }
  }

  return processed;
}

export interface WhatsappWorkerHandle {
  triggerNow: () => Promise<void>;
  stop: () => void;
}

export function startWhatsappWorker(
  db: Database.Database,
  outDir: string,
  options?: { pollIntervalMs?: number; fetcher?: typeof fetch },
): WhatsappWorkerHandle {
  recoverStaleProcessing(db);

  const pollIntervalMs = options?.pollIntervalMs ?? 10_000;
  const fetcher = options?.fetcher ?? fetch;
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let pendingRerun = false;

  const runLoop = async () => {
    if (stopped) return;
    if (inFlight) {
      pendingRerun = true;
      return inFlight;
    }
    inFlight = (async () => {
      try {
        do {
          pendingRerun = false;
          if (stopped) break;
          const settings = getRestaurantSettings(db);
          await processOutboxOnce(db, settings, outDir, fetcher);
        } while (pendingRerun && !stopped);
      } catch (err) {
        console.error('[WhatsApp Worker] Poll error:', err);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  const timer = setInterval(() => {
    void runLoop();
  }, pollIntervalMs);

  return {
    triggerNow: () => runLoop(),
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
