import { describe, expect, it, vi } from 'vitest';
import { createRelayApp } from '../index';
import { createWhatsappClient } from '../whatsappClient';

function buildSendForm(overrides?: { omitPdf?: boolean; phone?: string }) {
  const form = new FormData();
  if (!overrides?.omitPdf) {
    const pdfBytes = new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF'));
    form.append('pdf', new File([pdfBytes], 'RC-26-27-0001.pdf', { type: 'application/pdf' }));
  }
  if (overrides?.phone !== '') {
    form.append('phone', overrides?.phone ?? '+919876543210');
  }
  form.append('customerName', 'Ananya');
  form.append('invoiceNumber', 'RC/26-27/0001');
  form.append('totalFormatted', 'Rs.310.00');
  form.append('restaurantName', 'THE RETRO CAFETERIA');
  return form;
}

describe('WhatsApp Cloud Relay', () => {
  it('returns health status on GET /health', async () => {
    const app = createRelayApp({
      relaySecret: 'super-secret',
      whatsappClient: createWhatsappClient({
        accessToken: 'token',
        phoneNumberId: '12345',
      }),
    });

    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: 'retro-whatsapp-relay' });
  });

  it('rejects requests missing or mismatching X-Relay-Secret with 401 before calling Graph API', async () => {
    const fetchMock = vi.fn();
    const app = createRelayApp({
      relaySecret: 'super-secret',
      whatsappClient: createWhatsappClient({
        accessToken: 'token',
        phoneNumberId: '12345',
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    });

    const missingRes = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      body: buildSendForm(),
    });
    expect(missingRes.status).toBe(401);

    const wrongRes = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      headers: { 'X-Relay-Secret': 'wrong-secret' },
      body: buildSendForm(),
    });
    expect(wrongRes.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates multipart payload and returns 400 when PDF or phone is missing', async () => {
    const fetchMock = vi.fn();
    const app = createRelayApp({
      relaySecret: 'super-secret',
      whatsappClient: createWhatsappClient({
        accessToken: 'token',
        phoneNumberId: '12345',
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    });

    const noPdfRes = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      headers: { 'X-Relay-Secret': 'super-secret' },
      body: buildSendForm({ omitPdf: true }),
    });
    expect(noPdfRes.status).toBe(400);

    const noPhoneRes = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      headers: { 'X-Relay-Secret': 'super-secret' },
      body: buildSendForm({ phone: '' }),
    });
    expect(noPhoneRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uploads PDF to Graph /media and dispatches Utility template to /messages', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'media-999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messages: [{ id: 'wamid.test123' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const app = createRelayApp({
      relaySecret: 'super-secret',
      whatsappClient: createWhatsappClient({
        accessToken: 'meta-token',
        phoneNumberId: '987654321',
        templateName: 'receipt_pdf_v1',
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    });

    const res = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      headers: { 'X-Relay-Secret': 'super-secret' },
      body: buildSendForm(),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, messageId: 'wamid.test123' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [mediaUrl, mediaInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(mediaUrl).toBe('https://graph.facebook.com/v21.0/987654321/media');
    expect(mediaInit.method).toBe('POST');
    expect((mediaInit.headers as Record<string, string>).Authorization).toBe('Bearer meta-token');
    expect(mediaInit.body).toBeInstanceOf(FormData);

    const [msgUrl, msgInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(msgUrl).toBe('https://graph.facebook.com/v21.0/987654321/messages');
    expect(msgInit.method).toBe('POST');
    const msgPayload = JSON.parse(String(msgInit.body));
    expect(msgPayload).toMatchObject({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'template',
      template: {
        name: 'receipt_pdf_v1',
        language: { code: 'en' },
        components: [
          {
            type: 'header',
            parameters: [
              {
                type: 'document',
                document: { id: 'media-999', filename: 'RC-26-27-0001.pdf' },
              },
            ],
          },
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Ananya' },
              { type: 'text', text: 'RC/26-27/0001' },
              { type: 'text', text: 'Rs.310.00' },
              { type: 'text', text: 'THE RETRO CAFETERIA' },
            ],
          },
        ],
      },
    });
  });

  it('returns 502 when Graph API returns an error', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const app = createRelayApp({
      relaySecret: 'super-secret',
      whatsappClient: createWhatsappClient({
        accessToken: 'bad-token',
        phoneNumberId: '987654321',
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    });

    const res = await app.request('/relay/whatsapp/send-pdf', {
      method: 'POST',
      headers: { 'X-Relay-Secret': 'super-secret' },
      body: buildSendForm(),
    });

    expect(res.status).toBe(502);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('Invalid OAuth access token');
  });
});
