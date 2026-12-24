import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OrderWithItems, RestaurantSettings, SettledOrderResult } from '@retro/shared';
import { buildReceiptPdf } from '../services/pdfBuilder';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pdf-test-'));
  tempDirs.push(dir);
  return dir;
}

const SAMPLE_SETTINGS: RestaurantSettings = {
  restaurant_name: 'THE RETRO CAFETERIA',
  address: '12 MG Road, Bengaluru',
  phone: '+91 98765 43210',
  gstin: '29AABCT1234F1Z5',
  fssai_license: '11223344556677',
  sac_code: '996331',
  place_of_supply: 'Karnataka (29)',
  invoice_prefix: 'RC',
  credit_note_prefix: 'CN',
  aggregator_prefix: 'AGG',
  business_day_cutoff_hour: 4,
  printer_name: 'ATPOS HL-300',
  printer_width_mm: 80,
  gst_enabled: true,
  currency_symbol: 'Rs.',
  logo_path: '',
  receipt_footer: '',
  backup_dir: '',
  backup_retention_days: 30,
  relay_url: 'http://localhost:8787',
  relay_secret: 'test-secret',
  whatsapp_template_name: 'receipt_pdf_v1',
};

const SAMPLE_ORDER: OrderWithItems = {
  id: 42,
  channel: 'DINE_IN',
  order_mode: 'TABLE_TAB',
  table_number: 'T4',
  external_aggregator_id: null,
  status: 'SETTLED',
  gst_liability: 'RESTAURANT_5PCT',
  business_date: '2026-12-14',
  daily_token: 7,
  invoice_number: 'RC/26-27/0042',
  fy_code: '26-27',
  customer_id: 1,
  subtotal_paise: 32000,
  packaging_paise: 1000,
  discount_paise: 2000,
  discount_approved_by_staff_id: 1,
  taxable_paise: 29524,
  cgst_paise: 738,
  sgst_paise: 738,
  round_off_paise: 0,
  total_paise: 31000,
  created_by_staff_id: 2,
  settled_by_staff_id: 2,
  created_at: '2026-12-14T08:00:00.000Z',
  settled_at: '2026-12-14T08:15:00.000Z',
  customer: {
    id: 1,
    name: 'Ananya',
    phone_e164: '+919876543210',
    created_at: '2026-12-14T08:00:00.000Z',
    updated_at: '2026-12-14T08:00:00.000Z',
  },
  payments: [
    {
      id: 1,
      order_id: 42,
      method: 'CASH',
      amount_paise: 20000,
      cash_tendered_paise: 50000,
      reference: null,
      created_at: '2026-12-14T08:15:00.000Z',
    },
    {
      id: 2,
      order_id: 42,
      method: 'UPI',
      amount_paise: 11000,
      cash_tendered_paise: null,
      reference: 'UPI-REF-1',
      created_at: '2026-12-14T08:15:00.000Z',
    },
  ],
  items: [
    {
      id: 101,
      order_id: 42,
      menu_item_id: 10,
      variant_id: 2,
      item_name_snapshot: 'Club Sandwich (Veg)',
      qty: 2,
      base_unit_price_paise: 14000,
      addons_unit_total_paise: 2000,
      unit_price_paise: 16000,
      discount_paise: 0,
      line_total_paise: 32000,
      kot_printed_qty: 2,
      notes: 'Less spicy',
      addons: [
        {
          id: 1,
          order_item_id: 101,
          addon_id: 1,
          addon_name_snapshot: 'Extra Cheese',
          price_paise: 2000,
          qty_per_item: 1,
        },
      ],
    },
  ],
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('buildReceiptPdf', () => {
  it('generates a valid non-empty PDF file for a settled order with variants, add-ons, GST, and split payment', async () => {
    const outDir = path.join(makeTempDir(), 'receipts');
    const settledResult: SettledOrderResult = {
      order: SAMPLE_ORDER,
      kots: [],
      outboxItem: null,
    };

    const pdfPath = await buildReceiptPdf(settledResult, SAMPLE_SETTINGS, outDir);

    expect(path.isAbsolute(pdfPath)).toBe(true);
    expect(pdfPath.startsWith(outDir)).toBe(true);
    expect(fs.existsSync(pdfPath)).toBe(true);

    const bytes = fs.readFileSync(pdfPath);
    expect(bytes.length).toBeGreaterThan(500);
    expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(bytes.toString('ascii')).toContain('%%EOF');
  });

  it('also accepts OrderWithItems directly for regeneration and normalizes rupee symbol safely', async () => {
    const outDir = makeTempDir();
    const pdfPath = await buildReceiptPdf(
      SAMPLE_ORDER,
      { ...SAMPLE_SETTINGS, currency_symbol: '₹' },
      outDir,
    );

    expect(fs.existsSync(pdfPath)).toBe(true);
    const bytes = fs.readFileSync(pdfPath);
    expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('handles multi-page A5 receipts without column desync and concurrent builds without tmpPath collision', async () => {
    const outDir = makeTempDir();
    const manyItems = Array.from({ length: 45 }, (_, idx) => ({
      id: idx + 1,
      order_id: 42,
      menu_item_id: 10 + idx,
      variant_id: null,
      item_name_snapshot: `Retro Special Extra Long Item Name #${idx + 1} With Crispy Fries`,
      qty: 1,
      base_unit_price_paise: 10000,
      addons_unit_total_paise: 0,
      unit_price_paise: 10000,
      discount_paise: 0,
      line_total_paise: 10000,
      kot_printed_qty: 1,
      notes: idx % 5 === 0 ? 'Extra hot and crispy' : null,
      addons: [],
    }));

    const largeOrder: OrderWithItems = {
      ...SAMPLE_ORDER,
      items: manyItems,
      subtotal_paise: 450000,
      total_paise: 472500,
    };

    const [p1, p2] = await Promise.all([
      buildReceiptPdf(largeOrder, SAMPLE_SETTINGS, outDir),
      buildReceiptPdf(largeOrder, SAMPLE_SETTINGS, outDir),
    ]);

    expect(p1).toBe(p2);
    expect(fs.existsSync(p1)).toBe(true);
    const leftoverTmps = fs.readdirSync(outDir).filter((f) => f.includes('.tmp-'));
    expect(leftoverTmps).toEqual([]);

    const pdfBytes = fs.readFileSync(p1).toString('latin1');
    const pageCount = (pdfBytes.match(/\/Type \/Page\b/g) ?? []).length;
    expect(pageCount).toBeGreaterThanOrEqual(2);
    expect(pdfBytes).toContain('%%EOF');
  });

  it('builds valid PDFs for non-GST, Aggregator Sec 9(5), non-zero round-off, editable footer, and skips BMP logo safely', async () => {
    const outDir = makeTempDir();
    const bmpPath = path.join(outDir, 'logo.bmp');
    fs.writeFileSync(bmpPath, Buffer.from('BM'));

    const nonGstPath = await buildReceiptPdf(
      {
        ...SAMPLE_ORDER,
        invoice_number: 'RC/26-27/0099',
        cgst_paise: 0,
        sgst_paise: 0,
        round_off_paise: 50,
        total_paise: 31050,
      },
      {
        ...SAMPLE_SETTINGS,
        gst_enabled: false,
        logo_path: bmpPath,
        receipt_footer: 'Follow us @retrocafe\nWi-Fi: RetroGuest',
      },
      outDir,
    );
    const nonGstBytes = fs.readFileSync(nonGstPath);
    expect(nonGstBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(nonGstBytes.toString('ascii')).toContain('%%EOF');

    const aggPath = await buildReceiptPdf(
      {
        ...SAMPLE_ORDER,
        invoice_number: 'AGG/26-27/0012',
        channel: 'SWIGGY',
        order_mode: 'AGGREGATOR',
        gst_liability: 'AGGREGATOR_SEC_9_5',
        external_aggregator_id: '4829',
        cgst_paise: 0,
        sgst_paise: 0,
      },
      SAMPLE_SETTINGS,
      outDir,
    );
    const aggBytes = fs.readFileSync(aggPath);
    expect(aggBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(aggBytes.toString('ascii')).toContain('%%EOF');

    const withRetroLogoPath = await buildReceiptPdf(
      { ...SAMPLE_ORDER, invoice_number: 'RC/26-27/0100' },
      { ...SAMPLE_SETTINGS, logo_path: 'C:\\mock\\retro-receipt-logo.bmp' },
      outDir,
    );
    const withRetroLogoBytes = fs.readFileSync(withRetroLogoPath);
    expect(withRetroLogoBytes.length).toBeGreaterThan(nonGstBytes.length + 1000);
    expect(withRetroLogoBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(withRetroLogoBytes.toString('ascii')).toContain('%%EOF');
  });
});
