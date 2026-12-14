import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createWhatsappClient, type WhatsappClient } from './whatsappClient';

export interface RelayAppDeps {
  relaySecret: string;
  whatsappClient: WhatsappClient;
}

const MAX_PDF_BYTES = 10 * 1024 * 1024;

function secretsMatch(expected: string, provided: string | undefined): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function createRelayApp(deps: RelayAppDeps) {
  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true, service: 'retro-whatsapp-relay' }));

  app.post('/relay/whatsapp/send-pdf', async (c) => {
    const providedSecret = c.req.header('X-Relay-Secret');
    if (!secretsMatch(deps.relaySecret, providedSecret)) {
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }

    const body = await c.req.parseBody();
    const pdfPart = body.pdf;
    const phone = asTrimmedString(body.phone);
    const customerName = asTrimmedString(body.customerName) || 'Customer';
    const invoiceNumber = asTrimmedString(body.invoiceNumber);
    const totalFormatted = asTrimmedString(body.totalFormatted);
    const restaurantName = asTrimmedString(body.restaurantName);

    if (!(pdfPart instanceof Blob) || pdfPart.size === 0) {
      return c.json({ ok: false, error: 'Missing non-empty pdf file' }, 400);
    }
    if (pdfPart.size > MAX_PDF_BYTES) {
      return c.json({ ok: false, error: 'PDF exceeds 10MB limit' }, 400);
    }
    if (!phone || !invoiceNumber || !totalFormatted || !restaurantName) {
      return c.json(
        {
          ok: false,
          error: 'Missing required fields: phone, invoiceNumber, totalFormatted, restaurantName',
        },
        400,
      );
    }

    const pdfBytes = new Uint8Array(await pdfPart.arrayBuffer());
    const rawName = pdfPart instanceof File && pdfPart.name ? pdfPart.name : `${invoiceNumber}.pdf`;
    const safeFilename = rawName.replace(/[^a-zA-Z0-9._-]+/g, '-');

    try {
      const mediaId = await deps.whatsappClient.uploadMediaPdf(pdfBytes, safeFilename);
      const messageId = await deps.whatsappClient.sendReceiptTemplate({
        toPhoneE164: phone,
        mediaId,
        filename: safeFilename,
        customerName,
        invoiceNumber,
        totalFormatted,
        restaurantName,
      });
      return c.json({ ok: true, messageId });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'WhatsApp delivery failed';
      return c.json({ ok: false, error: message }, 502);
    }
  });

  return app;
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const relaySecret = process.env.RELAY_SECRET ?? '';
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN ?? '';
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '';
  if (!relaySecret || !accessToken || !phoneNumberId) {
    console.error(
      '[Relay] Missing required env vars: RELAY_SECRET, WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID',
    );
    process.exit(1);
  }

  const app = createRelayApp({
    relaySecret,
    whatsappClient: createWhatsappClient({
      accessToken,
      phoneNumberId,
      graphApiVersion: process.env.WHATSAPP_GRAPH_VERSION || 'v21.0',
      templateName: process.env.WHATSAPP_TEMPLATE_NAME || 'receipt_pdf_v1',
      templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en',
    }),
  });

  const port = Number(process.env.PORT || 8787);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`[Relay] Listening on http://0.0.0.0:${info.port}`);
  });
}
