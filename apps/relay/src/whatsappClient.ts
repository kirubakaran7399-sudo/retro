export interface WhatsappClientConfig {
  accessToken: string;
  phoneNumberId: string;
  graphApiVersion?: string;
  templateName?: string;
  templateLanguage?: string;
  fetchFn?: typeof fetch;
}

export interface SendReceiptTemplateInput {
  toPhoneE164: string;
  mediaId: string;
  filename: string;
  customerName: string;
  invoiceNumber: string;
  totalFormatted: string;
  restaurantName: string;
}

export interface WhatsappClient {
  uploadMediaPdf(pdfBytes: Uint8Array, filename: string): Promise<string>;
  sendReceiptTemplate(input: SendReceiptTemplateInput): Promise<string>;
}

async function readGraphError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: { message?: string }; message?: string };
    return data.error?.message || data.message || `Graph API HTTP ${res.status}`;
  } catch {
    return `Graph API HTTP ${res.status}`;
  }
}

export function createWhatsappClient(config: WhatsappClientConfig): WhatsappClient {
  const version = config.graphApiVersion || 'v21.0';
  const templateName = config.templateName || 'receipt_pdf_v1';
  const templateLanguage = config.templateLanguage || 'en';
  const fetchFn = config.fetchFn ?? fetch;
  const baseUrl = `https://graph.facebook.com/${version}/${config.phoneNumberId}`;

  return {
    async uploadMediaPdf(pdfBytes: Uint8Array, filename: string): Promise<string> {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', 'application/pdf');
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);
      form.append('file', new Blob([copy], { type: 'application/pdf' }), filename);

      const res = await fetchFn(`${baseUrl}/media`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
        },
        body: form,
      });

      if (!res.ok) {
        throw new Error(await readGraphError(res));
      }

      const json = (await res.json()) as { id?: string };
      if (!json.id) {
        throw new Error('WhatsApp media upload did not return media id');
      }
      return json.id;
    },

    async sendReceiptTemplate(input: SendReceiptTemplateInput): Promise<string> {
      const recipientDigits = input.toPhoneE164.replace(/^\+/, '').replace(/\D/g, '');
      const res = await fetchFn(`${baseUrl}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: recipientDigits,
          type: 'template',
          template: {
            name: templateName,
            language: { code: templateLanguage },
            components: [
              {
                type: 'header',
                parameters: [
                  {
                    type: 'document',
                    document: {
                      id: input.mediaId,
                      filename: input.filename,
                    },
                  },
                ],
              },
              {
                type: 'body',
                parameters: [
                  { type: 'text', text: input.customerName || 'Customer' },
                  { type: 'text', text: input.invoiceNumber },
                  { type: 'text', text: input.totalFormatted },
                  { type: 'text', text: input.restaurantName },
                ],
              },
            ],
          },
        }),
      });

      if (!res.ok) {
        throw new Error(await readGraphError(res));
      }

      const json = (await res.json()) as { messages?: Array<{ id?: string }> };
      const messageId = json.messages?.[0]?.id;
      if (!messageId) {
        throw new Error('WhatsApp messages API did not return messageId');
      }
      return messageId;
    },
  };
}
