import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CreditNote, Kot, OrderWithItems, RestaurantSettings } from '@retro/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LogoRasterCache,
  encodeMonochromeBmpToEscPos,
  formatCreditNoteEscPos,
  formatCustomerBillEscPos,
  formatDailyZReportEscPos,
  formatKotEscPos,
  validateLogoBmp,
} from '../printing/escposFormatter';
import {
  PrintQueue,
  RAW_PRINTER_DLL_PATH,
  VirtualPreviewTransport,
  cleanPowerShellStderr,
  getWindowsPrinterStatus,
  resolveRawPrinterDllPath,
  type RawPrintTransport,
} from '../printing/windowsSpooler';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeSettings(overrides: Partial<RestaurantSettings> = {}): RestaurantSettings {
  return {
    restaurant_name: 'THE RETRO CAFETERIA',
    address: 'Shop 12, Retro Plaza, Main Market Road, Pune',
    phone: '+919876543210',
    gstin: '27AABCU9603R1ZM',
    fssai_license: '11524001000123',
    sac_code: '996331',
    place_of_supply: 'Maharashtra (27)',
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
    relay_url: '',
    relay_secret: '',
    whatsapp_template_name: 'retro_bill_receipt',
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderWithItems> = {}): OrderWithItems {
  return {
    id: 1,
    channel: 'DINE_IN',
    order_mode: 'TABLE_TAB',
    table_number: 'T4',
    external_aggregator_id: null,
    status: 'SETTLED',
    gst_liability: 'RESTAURANT_5PCT',
    business_date: '2026-12-13',
    daily_token: 17,
    invoice_number: 'RC/26-27/00042',
    fy_code: '26-27',
    customer_id: 1,
    subtotal_paise: 42000,
    packaging_paise: 2000,
    discount_paise: 2000,
    discount_approved_by_staff_id: 1,
    taxable_paise: 40000,
    cgst_paise: 1000,
    sgst_paise: 1000,
    round_off_paise: 0,
    total_paise: 42000,
    created_by_staff_id: 2,
    settled_by_staff_id: 2,
    created_at: '2026-12-13 14:15:00',
    settled_at: '2026-12-13 14:40:00',
    customer: {
      id: 1,
      name: 'Aarav Sharma',
      phone_e164: '+919811122233',
      created_at: '2026-12-13 14:00:00',
      updated_at: '2026-12-13 14:00:00',
    },
    items: [
      {
        id: 10,
        order_id: 1,
        menu_item_id: 5,
        variant_id: 2,
        item_name_snapshot: 'Belgian Dark Chocolate Waffle (Double Scoop)',
        qty: 2,
        base_unit_price_paise: 18000,
        addons_unit_total_paise: 3000,
        unit_price_paise: 21000,
        discount_paise: 0,
        line_total_paise: 42000,
        kot_printed_qty: 2,
        notes: 'Extra crispy please',
        addons: [
          {
            id: 101,
            order_item_id: 10,
            addon_id: 3,
            addon_name_snapshot: 'Roasted Hazelnut Crunch Topping',
            price_paise: 3000,
            qty_per_item: 1,
          },
        ],
      },
    ],
    payments: [
      {
        id: 50,
        order_id: 1,
        method: 'CASH',
        amount_paise: 20000,
        cash_tendered_paise: 20000,
        reference: null,
        created_at: '2026-12-13 14:40:00',
      },
      {
        id: 51,
        order_id: 1,
        method: 'UPI',
        amount_paise: 22000,
        cash_tendered_paise: null,
        reference: 'UPI-9988',
        created_at: '2026-12-13 14:40:00',
      },
    ],
    ...overrides,
  };
}

/**
 * Extracts printable text lines from an ESC/POS buffer along with the active column width (48 normal, 24 double-size).
 */
function extractPrintableLinesWithWidth(
  buf: Buffer,
  baseWidth = 48,
): Array<{ text: string; maxCols: number }> {
  const result: Array<{ text: string; maxCols: number }> = [];
  let currentBytes: number[] = [];
  let activeMaxCols = baseWidth;
  let i = 0;

  const flushLine = () => {
    result.push({ text: Buffer.from(currentBytes).toString('utf8'), maxCols: activeMaxCols });
    currentBytes = [];
  };

  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x1b) {
      const cmd = buf[i + 1];
      if (cmd === 0x40) {
        activeMaxCols = baseWidth;
        i += 2;
      } else if (cmd === 0x26) {
        const yBytes = buf[i + 2];
        const c1 = buf[i + 3];
        const c2 = buf[i + 4];
        let pos = i + 5;
        for (let c = c1; c <= c2; c += 1) {
          const xCols = buf[pos] ?? 0;
          pos += 1 + yBytes * xCols;
        }
        i = pos;
      } else {
        i += 3;
      }
      continue;
    }
    if (b === 0x1d) {
      const cmd = buf[i + 1];
      if (cmd === 0x76 && buf[i + 2] === 0x30) {
        const xBytes = buf.readUInt16LE(i + 4);
        const yRows = buf.readUInt16LE(i + 6);
        i += 8 + xBytes * yRows;
        continue;
      }
      if (cmd === 0x56) {
        const m = buf[i + 2];
        i += m === 0x41 || m === 0x42 ? 4 : 3;
        continue;
      }
      if (cmd === 0x21) {
        activeMaxCols = buf[i + 2] === 0x11 ? Math.floor(baseWidth / 2) : baseWidth;
      }
      i += 3;
      continue;
    }
    if (b === 0x0a) {
      flushLine();
    } else {
      currentBytes.push(b);
    }
    i += 1;
  }
  if (currentBytes.length > 0) {
    flushLine();
  }
  return result;
}

function extractPrintableLines(buf: Buffer): string[] {
  return extractPrintableLinesWithWidth(buf).map((entry) => entry.text);
}

function build1BitBmp(width: number, height: number, darkPixels: Set<string>, topDown = false): Buffer {
  const rowBytes = Math.floor((width + 31) / 32) * 4;
  const paletteSize = 8; // 2 * 4 bytes
  const pixelOffset = 14 + 40 + paletteSize;
  const fileSize = pixelOffset + rowBytes * height;
  const buf = Buffer.alloc(fileSize, 0);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(pixelOffset, 10);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(topDown ? -height : height, 22);
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(1, 28); // bpp
  buf.writeUInt32LE(0, 30); // BI_RGB

  // Palette 0 = white (255,255,255), Palette 1 = black (0,0,0)
  buf[54] = 255;
  buf[55] = 255;
  buf[56] = 255;
  buf[57] = 0;
  buf[58] = 0;
  buf[59] = 0;
  buf[60] = 0;
  buf[61] = 0;

  for (let y = 0; y < height; y++) {
    const fileRow = topDown ? y : height - 1 - y;
    const rowStart = pixelOffset + fileRow * rowBytes;
    for (let x = 0; x < width; x++) {
      if (darkPixels.has(`${x},${y}`)) {
        const byteIdx = rowStart + Math.floor(x / 8);
        const bitMask = 0x80 >> (x % 8);
        buf[byteIdx] |= bitMask;
      }
    }
  }
  return buf;
}

function build24BitBmp(width: number, height: number, darkPixels: Set<string>): Buffer {
  const rowBytes = Math.floor((24 * width + 31) / 32) * 4;
  const pixelOffset = 14 + 40;
  const fileSize = pixelOffset + rowBytes * height;
  const buf = Buffer.alloc(fileSize, 255); // default white

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(0, 6);
  buf.writeUInt32LE(pixelOffset, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);

  for (let y = 0; y < height; y++) {
    const fileRow = height - 1 - y;
    const rowStart = pixelOffset + fileRow * rowBytes;
    for (let x = 0; x < width; x++) {
      const px = rowStart + x * 3;
      const isDark = darkPixels.has(`${x},${y}`);
      const val = isDark ? 10 : 250;
      buf[px] = val;
      buf[px + 1] = val;
      buf[px + 2] = val;
    }
  }
  return buf;
}

function build8BitBmp(width: number, height: number, darkPixels: Set<string>): Buffer {
  const rowBytes = Math.floor((8 * width + 31) / 32) * 4;
  const paletteSize = 2 * 4; // 2 entries: 0=white, 1=dark gray
  const pixelOffset = 14 + 40 + paletteSize;
  const fileSize = pixelOffset + rowBytes * height;
  const buf = Buffer.alloc(fileSize, 0);

  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(pixelOffset, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(8, 28);
  buf.writeUInt32LE(0, 30);

  // Palette 0 = white, Palette 1 = dark (20, 20, 20)
  buf[54] = 255;
  buf[55] = 255;
  buf[56] = 255;
  buf[58] = 20;
  buf[59] = 20;
  buf[60] = 20;

  for (let y = 0; y < height; y++) {
    const fileRow = height - 1 - y;
    const rowStart = pixelOffset + fileRow * rowBytes;
    for (let x = 0; x < width; x++) {
      buf[rowStart + x] = darkPixels.has(`${x},${y}`) ? 1 : 0;
    }
  }
  return buf;
}

describe('escposFormatter', () => {
  it('encodes 1-bit, 8-bit, and 24-bit BMPs into GS v 0 raster and clamps width to 576px', () => {
    const dark1 = new Set(['0,0', '7,0', '1,1']);
    const bmp1BottomUp = build1BitBmp(8, 2, dark1, false);
    const escpos1 = encodeMonochromeBmpToEscPos(bmp1BottomUp);

    expect(escpos1.subarray(0, 4)).toEqual(Buffer.from([0x1d, 0x76, 0x30, 0x00]));
    expect(escpos1.readUInt16LE(4)).toBe(1); // 8px -> 1 byte wide
    expect(escpos1.readUInt16LE(6)).toBe(2); // 2px tall
    expect(escpos1[8]).toBe(0b10000001);
    expect(escpos1[9]).toBe(0b01000000);

    const bmp1TopDown = build1BitBmp(8, 2, dark1, true);
    expect(encodeMonochromeBmpToEscPos(bmp1TopDown)).toEqual(escpos1);

    const bmp8 = build8BitBmp(8, 2, dark1);
    expect(encodeMonochromeBmpToEscPos(bmp8)).toEqual(escpos1);

    const bmp24 = build24BitBmp(8, 2, dark1);
    expect(encodeMonochromeBmpToEscPos(bmp24)).toEqual(escpos1);

    const wideBmp = build1BitBmp(600, 1, new Set(['0,0', '575,0', '599,0']));
    const wideEscpos = encodeMonochromeBmpToEscPos(wideBmp);
    expect(wideEscpos.readUInt16LE(4)).toBe(72); // clamped to 576px = 72 bytes
    expect(wideEscpos.readUInt16LE(6)).toBe(1);
    expect(wideEscpos.length).toBe(8 + 72);

    expect(() => encodeMonochromeBmpToEscPos(Buffer.from('NOTABMP'))).toThrow();

    // Reject BMP where pixelOffset overlaps the BITMAPINFOHEADER (< 14 + dibHeaderSize)
    const malformedBmp = build1BitBmp(8, 2, dark1, false);
    malformedBmp.writeUInt32LE(20, 10); // pixelOffset = 20 < 14 + 40 = 54
    expect(() => encodeMonochromeBmpToEscPos(malformedBmp)).toThrow(/INVALID_BMP_PIXEL_OFFSET/);
  });

  it('caches encoded BMP logo rasters by path and mtime', () => {
    const dir = createTempDir('retro-logo-');
    const logoPath = path.join(dir, 'logo.bmp');
    fs.writeFileSync(logoPath, build1BitBmp(8, 2, new Set(['0,0'])));

    const cache = new LogoRasterCache();
    const first = cache.getLogoRaster(logoPath);
    const second = cache.getLogoRaster(logoPath);
    expect(first).toBeInstanceOf(Buffer);
    expect(second).toBe(first); // exact cached buffer reference

    fs.writeFileSync(logoPath, build1BitBmp(8, 2, new Set(['1,0'])));
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(logoPath, future, future);
    const updated = cache.getLogoRaster(logoPath);
    expect(updated).toBeInstanceOf(Buffer);
    expect(updated).not.toBe(first);
    expect(updated![8]).toBe(0b01000000);

    expect(cache.getLogoRaster('')).toBeUndefined();
    expect(cache.getLogoRaster(path.join(dir, 'missing.bmp'))).toBeUndefined();
  });

  it('formats RESTAURANT_5PCT tax invoice with 48-char wrapping, logo, tax details, DUPLICATE banner, and GS V auto-cut', () => {
    const order = makeOrder({
      items: [
        {
          id: 10,
          order_id: 1,
          menu_item_id: 5,
          variant_id: 2,
          item_name_snapshot:
            'Extra Long Retro Signature Belgian Dark Chocolate Overload Waffle (Double Scoop Special)',
          qty: 2,
          base_unit_price_paise: 18000,
          addons_unit_total_paise: 3000,
          unit_price_paise: 21000,
          discount_paise: 0,
          line_total_paise: 42000,
          kot_printed_qty: 2,
          notes: null,
          addons: [
            {
              id: 101,
              order_item_id: 10,
              addon_id: 3,
              addon_name_snapshot: 'Caramelized Roasted Hazelnut & Almond Crunch Topping',
              price_paise: 3000,
              qty_per_item: 1,
            },
          ],
        },
      ],
    });
    const settings = makeSettings();
    const logoRaster = encodeMonochromeBmpToEscPos(build1BitBmp(8, 2, new Set(['0,0'])));

    const buf = formatCustomerBillEscPos(order, settings, {
      isDuplicate: true,
      logoRaster,
    });

    // Contains logo raster & GS V auto-cut sequence (0x1d 0x56 0x42 0x00)
    expect(buf.includes(logoRaster)).toBe(true);
    expect(buf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));

    const lines = extractPrintableLines(buf);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }

    const text = lines.join('\n');
    expect(text).toContain('THE RETRO CAFETERIA');
    expect(text).toContain('27AABCU9603R1ZM');
    expect(text).toContain('11524001000123');
    expect(text).toContain('996331');
    expect(text).toContain('Maharashtra (27)');
    expect(text).toContain('*** DUPLICATE ***');
    expect(text).toContain('TAX INVOICE');
    expect(text).toContain('RC/26-27/00042');
    expect(text).toContain('Aarav Sharma');
    expect(text).toContain('Rate');
    expect(text).toContain('Items: 1');
    expect(text).toContain('Qty: 2');
    expect(text).toContain('Belgian Dark');
    expect(text).toContain('Chocolate Overload Waffle');
    expect(text).toContain('Hazelnut');
    expect(text).toContain('Packaging');
    expect(text).toContain('Discount');
    expect(text).toContain('Taxable Value');
    expect(text).toContain('CGST 2.5%');
    expect(text).toContain('SGST 2.5%');
    expect(text).not.toContain('Round-off');
    expect(text).toContain('Grand Total');
    expect(text).toContain('Rs.420.00');
    expect(text).toContain('Paid (CASH)');
    expect(text).toContain('Paid (UPI - UPI-9988)');
  });

  it('encodes ₹ via ESC & custom 12x24 glyph (no raw UTF-8 Γé╣) and formats PROFORMA / ESTIMATE bill variant', () => {
    const order = makeOrder();
    const settings = makeSettings({ currency_symbol: '₹' });

    const buf = formatCustomerBillEscPos(order, settings, { isProforma: true });
    expect(buf.includes(Buffer.from([0x1b, 0x26, 0x03, 0x7e, 0x7e, 0x0c]))).toBe(true);
    expect(buf.includes(Buffer.from([0x1b, 0x25, 0x01]))).toBe(true);
    expect(buf.includes(Buffer.from([0xe2, 0x82, 0xb9]))).toBe(false);

    const lines = extractPrintableLines(buf);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    const text = lines.join('\n');

    expect(text).toContain('*** PROFORMA / ESTIMATE ***');
    expect(text).toContain('NOT A TAX INVOICE');
    expect(text).toContain('~420.00');
    expect(text).not.toContain('₹');
    expect(buf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));
  });

  it('formats AGGREGATOR_SEC_9_5 (Swiggy/Zomato) slip without TAX INVOICE header and with prominent 4-digit Rider Code', () => {
    const order = makeOrder({
      channel: 'SWIGGY',
      order_mode: 'AGGREGATOR',
      table_number: null,
      external_aggregator_id: '4829',
      gst_liability: 'AGGREGATOR_SEC_9_5',
      invoice_number: 'AGG/26-27/00019',
      daily_token: 23,
      taxable_paise: 42000,
      cgst_paise: 0,
      sgst_paise: 0,
      payments: [
        {
          id: 55,
          order_id: 1,
          method: 'AGGREGATOR_PAYOUT',
          amount_paise: 42000,
          cash_tendered_paise: null,
          reference: 'SWIGGY-4829',
          created_at: '2026-12-13 15:00:00',
        },
      ],
    });

    const buf = formatCustomerBillEscPos(order, makeSettings());
    const lines = extractPrintableLines(buf);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    const text = lines.join('\n');

    expect(text).toContain('AGGREGATOR ORDER SLIP');
    expect(text).not.toContain('TAX INVOICE');
    expect(text).toContain('4829');
    expect(text).toContain('AGG/26-27/00019');
    expect(text).toContain('Settled via Platform Payout');
    expect(text).toContain('GST u/s 9(5) by Platform');
    expect(buf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));

    // Double-size lines (>24 chars) must wrap at 24 columns when GS ! 0x11 is active
    const longRiderOrder = makeOrder({
      channel: 'SWIGGY',
      order_mode: 'AGGREGATOR',
      table_number: null,
      external_aggregator_id: 'SWIGGY-LONG-RIDER-CODE-9988',
      gst_liability: 'AGGREGATOR_SEC_9_5',
      invoice_number: 'AGG/26-27/00020',
    });
    const longRiderBill = formatCustomerBillEscPos(longRiderOrder, makeSettings());
    const entries = extractPrintableLinesWithWidth(longRiderBill);
    const doubleSizeLines = entries.filter((e) => e.maxCols === 24);
    expect(doubleSizeLines.length).toBeGreaterThan(1);
    for (const entry of entries) {
      expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
    }
  });

  it('formats ORDER KOT and CANCEL KOT with variants, add-ons, kitchen notes, rider code, DUPLICATE banner, and GS V auto-cut', () => {
    const orderKot: Kot = {
      id: 1,
      order_id: 1,
      kot_number_daily: 8,
      business_date: '2026-12-13',
      kot_type: 'ORDER',
      cancel_reason: null,
      approved_by_staff_id: null,
      items_json: JSON.stringify([
        {
          orderItemId: 10,
          menuItemId: 5,
          variantId: 2,
          itemNameSnapshot: 'Classic Cold Coffee (Large)',
          qty: 2,
          notes: 'Less ice, no sugar',
          addons: [{ addonId: 3, name: 'Espresso Shot', qtyPerItem: 1 }],
        },
      ]),
      printed_at: '2026-12-13 14:20:00',
    };

    const kotBuf = formatKotEscPos(
      orderKot,
      {
        channel: 'ZOMATO',
        order_mode: 'AGGREGATOR',
        table_number: null,
        daily_token: 31,
        external_aggregator_id: '7391',
      },
      makeSettings(),
      { isDuplicate: true },
    );

    const kotEntries = extractPrintableLinesWithWidth(kotBuf);
    for (const entry of kotEntries) {
      expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
    }
    const kotText = kotEntries.map((e) => e.text).join('\n');
    expect(kotText).toContain('*** DUPLICATE ***');
    expect(kotText).toContain('KOT #8');
    expect(kotText).toContain('ZOMATO');
    expect(kotText).toContain('7391');
    expect(kotText).toContain('#31');
    expect(kotText).toContain('2x Classic Cold Coffee (Large)');
    expect(kotText).toContain('Espresso Shot');
    expect(kotText).toContain('Less ice, no sugar');
    expect(kotBuf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));

    const dineInKotBuf = formatKotEscPos(
      orderKot,
      {
        channel: 'DINE_IN',
        order_mode: 'TABLE_TAB',
        table_number: '4',
        daily_token: 12,
        external_aggregator_id: null,
      },
      makeSettings(),
    );
    expect(extractPrintableLines(dineInKotBuf).join('\n')).toContain('DINE-IN T4');

    const cancelKot: Kot = {
      id: 2,
      order_id: 1,
      kot_number_daily: 9,
      business_date: '2026-12-13',
      kot_type: 'CANCEL',
      cancel_reason: 'Guest changed mind before prep',
      approved_by_staff_id: 1,
      items_json: JSON.stringify([
        {
          orderItemId: 10,
          menuItemId: 5,
          variantId: 2,
          itemNameSnapshot: 'Classic Cold Coffee (Large)',
          cancelledQty: 1,
          newQty: 1,
          notes: 'Less ice, no sugar',
          addons: [{ addonId: 3, name: 'Espresso Shot', qtyPerItem: 1 }],
        },
      ]),
      printed_at: '2026-12-13 14:22:00',
    };

    const cancelBuf = formatKotEscPos(
      cancelKot,
      {
        channel: 'DINE_IN',
        order_mode: 'TABLE_TAB',
        table_number: 'T4',
        daily_token: 12,
        external_aggregator_id: null,
      },
      makeSettings(),
    );
    const cancelText = extractPrintableLines(cancelBuf).join('\n');
    expect(cancelText).toContain('*** CANCEL KOT #9 ***');
    expect(cancelText).toContain('Guest changed mind before prep');
    expect(cancelText).toContain('Classic Cold Coffee (Large)');
    expect(cancelBuf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));
  });

  it('formats Credit Note slip with CN number, original invoice, reason, stock status, GST breakdown, and GS V auto-cut', () => {
    const creditNote: CreditNote = {
      id: 1,
      credit_note_number: 'CN/26-27/00003',
      fy_code: '26-27',
      business_date: '2026-12-13',
      original_order_id: 1,
      original_invoice_number: 'RC/26-27/00042',
      amount_paise: 42000,
      taxable_paise: 40000,
      cgst_paise: 1000,
      sgst_paise: 1000,
      reason: 'Customer allergic reaction to hazelnut',
      restore_stock: true,
      approved_by_staff_id: 1,
      created_at: '2026-12-13 15:10:00',
    };

    const buf = formatCreditNoteEscPos(creditNote, makeOrder(), makeSettings());
    const lines = extractPrintableLines(buf);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    const text = lines.join('\n');
    expect(text).toContain('*** CREDIT NOTE ***');
    expect(text).not.toContain('*** DUPLICATE ***');
    expect(text).toContain('CN/26-27/00003');
    expect(text).toContain('RC/26-27/00042');
    expect(text).toContain('Customer allergic reaction to hazelnut');
    expect(text).toContain('YES');
    expect(text).toContain('Rs.400.00');
    expect(text).toContain('Rs.10.00');
    expect(text).toContain('Rs.420.00');
    expect(buf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));

    const dupLines = extractPrintableLines(
      formatCreditNoteEscPos(creditNote, makeOrder(), makeSettings(), { isDuplicate: true }),
    );
    for (const line of dupLines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    const dupIdx = dupLines.findIndex((l) => l.includes('*** DUPLICATE ***'));
    const cnIdx = dupLines.findIndex((l) => l.includes('*** CREDIT NOTE ***'));
    expect(dupIdx).toBeGreaterThanOrEqual(0);
    expect(cnIdx).toBeGreaterThan(dupIdx);
  });
});

describe('windowsSpooler PrintQueue', () => {
  it('delivers back-to-back Customer Bill and KOT jobs sequentially in FIFO order', async () => {
    const events: string[] = [];
    const transport: RawPrintTransport = {
      async sendRaw(_printerName, data) {
        const label = data.toString('utf8');
        events.push(`start:${label}`);
        await new Promise((resolve) => setTimeout(resolve, label === 'BILL' ? 30 : 5));
        events.push(`end:${label}`);
      },
    };

    const queue = new PrintQueue(transport);
    const [res1, res2] = await Promise.all([
      queue.enqueueRaw('ATPOS HL-300', Buffer.from('BILL')),
      queue.enqueueRaw('ATPOS HL-300', Buffer.from('KOT')),
    ]);

    expect(res1).toEqual({ ok: true });
    expect(res2).toEqual({ ok: true });
    expect(events).toEqual(['start:BILL', 'end:BILL', 'start:KOT', 'end:KOT']);
  });

  it('resolves { ok: false, timedOut: true } after 5000ms on hung transport, aborts signal, and allows next job to run', async () => {
    vi.useFakeTimers();

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      let callCount = 0;
      let firstSignal: AbortSignal | undefined;
      let secondSignal: AbortSignal | undefined;
      const transport: RawPrintTransport = {
        sendRaw(_printerName, _data, signal) {
          callCount += 1;
          if (callCount === 1) {
            firstSignal = signal;
            return new Promise<void>(() => {
              // hung forever
            });
          }
          secondSignal = signal;
          return Promise.resolve();
        },
      };

      const queue = new PrintQueue(transport);
      const hungPromise = queue.enqueueRaw('ATPOS HL-300', Buffer.from('HUNG_BILL'));
      const secondPromise = queue.enqueueRaw('ATPOS HL-300', Buffer.from('NEXT_KOT'));

      await vi.advanceTimersByTimeAsync(0);
      expect(firstSignal).toBeDefined();
      expect(firstSignal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(5000);

      const hungResult = await hungPromise;
      const secondResult = await secondPromise;

      expect(firstSignal?.aborted).toBe(true);
      expect(secondSignal?.aborted).toBe(false);
      expect(hungResult).toEqual({
        ok: false,
        timedOut: true,
        error: 'Print timed out after 5000ms',
      });
      expect(secondResult).toEqual({ ok: true });
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('captures transport rejections cleanly and writes virtual preview files', async () => {
    const failingTransport: RawPrintTransport = {
      async sendRaw() {
        throw new Error('Printer offline');
      },
    };
    const failQueue = new PrintQueue(failingTransport);
    const failRes = await failQueue.enqueueRaw('ATPOS HL-300', Buffer.from('TEST'));
    expect(failRes).toEqual({
      ok: false,
      timedOut: false,
      error: 'Printer offline',
    });

    const previewDir = createTempDir('retro-preview-');
    const previewTransport = new VirtualPreviewTransport(previewDir);
    const previewQueue = new PrintQueue(previewTransport);
    const bill = formatCustomerBillEscPos(makeOrder(), makeSettings());
    const previewRes = await previewQueue.enqueueRaw('ATPOS HL-300', bill);
    expect(previewRes.ok).toBe(true);

    const files = fs.readdirSync(previewDir);
    expect(files.some((f) => f.endsWith('.bin'))).toBe(true);
    expect(files.some((f) => f.endsWith('.txt'))).toBe(true);
  });

  it('formats 48-char Daily Z-Report, validates logo BMPs, and queries printer status safely', async () => {
    const zBuf = formatDailyZReportEscPos(
      {
        periodType: 'DAILY',
        periodValue: '2026-12-14',
        directOrderCount: 3,
        directGrossPaise: 50000,
        directDiscountPaise: 2000,
        directTaxablePaise: 45714,
        directCgstPaise: 1143,
        directSgstPaise: 1143,
        directRoundOffPaise: 0,
        directTotalPaise: 48000,
        cashTotalPaise: 20000,
        upiTotalPaise: 18000,
        cardTotalPaise: 10000,
        swiggyOrderCount: 1,
        swiggyTotalPaise: 15000,
        zomatoOrderCount: 1,
        zomatoTotalPaise: 12000,
        aggregatorPayoutTotalPaise: 27000,
        voidedCount: 1,
        creditNoteTotalPaise: 10000,
        directCreditNoteTotalPaise: 10000,
        aggregatorCreditNoteTotalPaise: 0,
        creditNoteTaxablePaise: 9524,
        creditNoteCgstPaise: 238,
        creditNoteSgstPaise: 238,
        netPayableGstPaise: 1810,
        creditNotes: [],
        topItems: [{ menuItemId: 1, variantId: null, itemName: 'Tea', qty: 4, revenuePaise: 6000 }],
      },
      makeSettings(),
    );
    expect(zBuf.subarray(-4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));
    const zLines = extractPrintableLines(zBuf);
    for (const line of zLines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    const zText = zLines.join('\n');
    expect(zText).toContain('DAILY Z-REPORT');
    expect(zText).toContain('Card');
    expect(zText).toContain('Net Payable GST');
    expect(zText).toContain('4x Tea');

    const dir = createTempDir('retro-bmp-val-');
    const validBmp = path.join(dir, 'ok.bmp');
    fs.writeFileSync(validBmp, build1BitBmp(16, 4, new Set(['0,0'])));
    expect(validateLogoBmp(validBmp)).toEqual({ ok: true, width: 16, height: 4 });

    const invalidBmp = path.join(dir, 'bad.bmp');
    fs.writeFileSync(invalidBmp, Buffer.from('not-a-bmp'));
    expect(validateLogoBmp(invalidBmp).ok).toBe(false);
    expect(validateLogoBmp(path.join(dir, 'missing.bmp')).ok).toBe(false);

    // M6: 24-bit BMP is rejected by validateLogoBmp (requires 1-bit monochrome)
    const bmp24Path = path.join(dir, 'test-24bit.bmp');
    fs.writeFileSync(bmp24Path, build24BitBmp(8, 2, new Set(['0,0'])));
    expect(validateLogoBmp(bmp24Path)).toEqual({
      ok: false,
      error: 'Logo BMP must be 1-bit monochrome (got 24-bit)',
    });

    const virtualStatus = await getWindowsPrinterStatus('ATPOS HL-300', { virtualPreview: true });
    expect(virtualStatus.status).toBe('VIRTUAL_PREVIEW');
  });

  it('sanitizes embedded newlines in twoCol item names so every line stays <= 48 chars', () => {
    const order = makeOrder({
      items: [
        {
          id: 99,
          order_id: 1,
          menu_item_id: 5,
          variant_id: null,
          item_name_snapshot: 'Signature Cold Coffee\nWith Extra Ice Cream\r\nAnd Chocolate Syrup',
          qty: 1,
          base_unit_price_paise: 15000,
          addons_unit_total_paise: 0,
          unit_price_paise: 15000,
          discount_paise: 0,
          line_total_paise: 15000,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
      ],
    });
    const buf = formatCustomerBillEscPos(order, makeSettings());
    const lines = extractPrintableLines(buf);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(48);
    }
    expect(lines.join('\n')).toContain('Signature Cold Coffee With Extra Ice Cream And');
    expect(lines.join('\n')).toContain('Chocolate Syrup');
  });

  it('shows Round-off only when non-zero, prints payment ref for UPI/CARD, and renders editable 2-line receipt_footer on 80mm and 58mm', () => {
    const order = makeOrder({
      round_off_paise: 50,
      total_paise: 42050,
      payments: [
        {
          id: 70,
          order_id: 1,
          method: 'CARD',
          amount_paise: 42050,
          cash_tendered_paise: null,
          reference: 'CARD-4411',
          created_at: '2026-12-13 14:40:00',
        },
      ],
    });
    const footer = 'Review us on Google!\nWi-Fi: RetroGuest | @retrocafe\nIgnored third line';

    const bill80Entries = extractPrintableLinesWithWidth(
      formatCustomerBillEscPos(order, makeSettings({ printer_width_mm: 80, receipt_footer: footer })),
      48,
    );
    for (const entry of bill80Entries) {
      expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
    }
    const bill80Text = bill80Entries.map((e) => e.text).join('\n');
    expect(bill80Text).toContain('Round-off');
    expect(bill80Text).toContain('Rs.0.50');
    expect(bill80Text).toContain('Paid (CARD - CARD-4411)');
    expect(bill80Text).toContain('Review us on Google!');
    expect(bill80Text).toContain('Wi-Fi: RetroGuest | @retrocafe');
    expect(bill80Text).not.toContain('Ignored third line');

    const bill58Entries = extractPrintableLinesWithWidth(
      formatCustomerBillEscPos(order, makeSettings({ printer_width_mm: 58, receipt_footer: footer })),
      32,
    );
    for (const entry of bill58Entries) {
      expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
    }
    const bill58Text = bill58Entries.map((e) => e.text).join('\n');
    expect(bill58Text).toContain('TOTAL');
    expect(bill58Text).toContain('Items: 1');
    expect(bill58Text).toContain('Qty: 2');
    expect(bill58Text).toContain('Review us on Google!');
    expect(bill58Text).toContain('Wi-Fi: RetroGuest | @retrocafe');
    expect(bill58Text).not.toContain('Ignored third line');

    const blankFooterText = extractPrintableLines(
      formatCustomerBillEscPos(makeOrder(), makeSettings({ receipt_footer: '   \n  ' })),
    ).join('\n');
    expect(blankFooterText).toContain('Thank you! Visit again.');
    expect(blankFooterText).not.toContain('Review us on Google!');
  });

  it('M2/m7: formats local date/time (no raw ISO Z), prints Cash Tendered/Change, and omits GST lines on Aggregator Credit Notes', () => {
    const order = makeOrder({
      payments: [
        {
          id: 1,
          order_id: 1,
          method: 'CASH',
          amount_paise: 14000,
          cash_tendered_paise: 20000,
          reference: null,
          created_at: '2026-12-13T10:30:00.000Z',
        },
      ],
    });
    const billText = extractPrintableLines(formatCustomerBillEscPos(order, makeSettings())).join('\n');
    expect(billText).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(billText).toContain('Cash Tendered');
    expect(billText).toContain('Rs.200.00');
    expect(billText).toContain('Change');
    expect(billText).toContain('Rs.60.00');

    const kotText = extractPrintableLines(
      formatKotEscPos(
        {
          id: 1,
          order_id: 1,
          business_date: '2026-12-13',
          kot_number_daily: 1,
          kot_type: 'ORDER',
          cancel_reason: null,
          items_json: '[]',
          approved_by_staff_id: null,
          printed_at: '2026-12-13T10:30:00.000Z',
        },
        order,
        makeSettings(),
      ),
    ).join('\n');
    expect(kotText).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);

    const aggOrder = makeOrder({
      channel: 'SWIGGY',
      order_mode: 'AGGREGATOR',
      gst_liability: 'AGGREGATOR_SEC_9_5',
      invoice_number: 'AGG/26-27/0001',
      cgst_paise: 0,
      sgst_paise: 0,
    });
    const aggCnText = extractPrintableLines(
      formatCreditNoteEscPos(
        {
          id: 2,
          credit_note_number: 'CN/26-27/0002',
          fy_code: '26-27',
          business_date: '2026-12-13',
          original_order_id: 1,
          original_invoice_number: 'AGG/26-27/0001',
          amount_paise: 14000,
          taxable_paise: 14000,
          cgst_paise: 0,
          sgst_paise: 0,
          reason: 'Order cancelled',
          restore_stock: false,
          approved_by_staff_id: 1,
          created_at: '2026-12-13T11:00:00.000Z',
        },
        aggOrder,
        makeSettings(),
      ),
    ).join('\n');
    expect(aggCnText).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(aggCnText).not.toContain('CGST 2.5%');
    expect(aggCnText).not.toContain('SGST 2.5%');
    expect(aggCnText).toContain('Credit Total');
  });

  it('M3: uses a versioned/hashed DLL path outside bare %TEMP% and extends default timeout on cold compile', async () => {
    expect(path.basename(RAW_PRINTER_DLL_PATH)).toMatch(/^RetroRawPrinter-[a-f0-9]{12}\.dll$/);
    if (process.env.LOCALAPPDATA) {
      expect(path.dirname(RAW_PRINTER_DLL_PATH)).not.toBe(path.resolve(os.tmpdir()));
    }
    const customDir = createTempDir('retro-spooler-');
    expect(resolveRawPrinterDllPath(customDir)).toBe(
      path.join(customDir, path.basename(RAW_PRINTER_DLL_PATH)),
    );

    const seenAborts: number[] = [];
    const coldTransport = {
      needsColdCompile: () => true,
      sendRaw: (_name: string, _data: Buffer, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 120);
          signal?.addEventListener('abort', () => {
            seenAborts.push(1);
            clearTimeout(t);
            resolve();
          });
        }),
    };
    const queue = new PrintQueue(coldTransport, 50);
    const res = await queue.enqueueRaw('ATPOS HL-300', Buffer.from('test'));
    expect(res.ok).toBe(true);
    expect(seenAborts).toHaveLength(0);
  });

  it('CTR-M1: cleanPowerShellStderr strips stack traces and extracts concise printer error', () => {
    const raw =
      'Exception calling "SendBytes" with "2" argument(s): "The printer name is invalid." ' +
      'At line:111 char:1 + [RawPrinterHelper]::SendBytes($printerName, $bytes) + ~~~~ ' +
      '+ CategoryInfo : NotSpecified: (:) [], MethodInvocationException ' +
      '+ FullyQualifiedErrorId : Win32Exception';
    expect(cleanPowerShellStderr(raw)).toBe('The printer name is invalid.');
  });

  it('marks test bill and test KOT with clear TEST PRINT banners instead of TAX INVOICE', () => {
    const order = makeOrder();
    const settings = makeSettings();
    const billText = extractPrintableLines(
      formatCustomerBillEscPos(order, settings, { isTest: true }),
    ).join('\n');
    expect(billText).toContain('*** TEST PRINT - NOT A BILL ***');
    expect(billText).toContain('TEST RECEIPT');
    expect(billText).not.toContain('TAX INVOICE');

    const kotText = extractPrintableLines(
      formatKotEscPos(
        {
          id: 0,
          order_id: 0,
          kot_number_daily: 1,
          business_date: '2026-12-13',
          kot_type: 'ORDER',
          cancel_reason: null,
          approved_by_staff_id: null,
          items_json: '[]',
          printed_at: '2026-12-13T10:00:00.000Z',
        },
        order,
        settings,
        { isTest: true },
      ),
    ).join('\n');
    expect(kotText).toContain('*** TEST KOT - NOT FOR KITCHEN ***');
  });

  it('wraps 58mm receipts to 32 columns, hides GST on non-GST bills, preserves historical GST, and omits SAC on aggregator slips', () => {
    const order = makeOrder({ cgst_paise: 0, sgst_paise: 0, taxable_paise: 24000, total_paise: 24000 });
    const nonGst58 = makeSettings({ printer_width_mm: 58, gst_enabled: false, sac_code: '' });
    const nonGstLines = extractPrintableLines(formatCustomerBillEscPos(order, nonGst58));
    for (const line of nonGstLines) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    const nonGstText = nonGstLines.join('\n');
    expect(nonGstText).toContain('BILL / RECEIPT');
    expect(nonGstText).not.toContain('TAX INVOICE');
    expect(nonGstText).not.toContain('CGST');
    expect(nonGstText).not.toContain('SGST');
    expect(nonGstText).not.toContain('GSTIN:');
    expect(nonGstText).not.toContain('SAC:');

    // Historical GST bill reprinted while gst_enabled is false must still display tax breakdown
    const historicalGstOrder = makeOrder({ cgst_paise: 571, sgst_paise: 572, taxable_paise: 22857, total_paise: 24000 });
    const histText = extractPrintableLines(formatCustomerBillEscPos(historicalGstOrder, nonGst58)).join('\n');
    expect(histText).toContain('TAX INVOICE');
    expect(histText).toContain('CGST 2.5%');
    expect(histText).toContain('SGST 2.5%');

    // Aggregator Sec 9(5) slip must omit GSTIN, SAC (no hardcoded 996331 fallback), and Place of Supply
    const aggOrder = makeOrder({
      channel: 'SWIGGY',
      order_mode: 'AGGREGATOR',
      gst_liability: 'AGGREGATOR_SEC_9_5',
      external_aggregator_id: '4821',
      cgst_paise: 0,
      sgst_paise: 0,
    });
    const aggText = extractPrintableLines(
      formatCustomerBillEscPos(aggOrder, makeSettings({ gst_enabled: true, sac_code: '' })),
    ).join('\n');
    expect(aggText).toContain('AGGREGATOR ORDER SLIP');
    expect(aggText).not.toContain('GSTIN:');
    expect(aggText).not.toContain('SAC:');
    expect(aggText).not.toContain('996331');
    expect(aggText).not.toContain('Place of Supply');
  });

  it('sanitizes ₹ in Special ₹99 Offer item names to Rs. on CP437 thermal receipts (80mm & 58mm, GST On & Off)', () => {
    const offerOrder = makeOrder({
      subtotal_paise: 29700,
      packaging_paise: 0,
      discount_paise: 0,
      taxable_paise: 28286,
      cgst_paise: 707,
      sgst_paise: 707,
      round_off_paise: 0,
      total_paise: 29700,
      items: [
        {
          id: 1,
          order_id: 1,
          menu_item_id: 1,
          variant_id: null,
          item_name_snapshot: 'Chicken Lollipop (5 pcs) (₹99)',
          qty: 1,
          base_unit_price_paise: 9900,
          addons_unit_total_paise: 0,
          unit_price_paise: 9900,
          discount_paise: 0,
          line_total_paise: 9900,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
        {
          id: 2,
          order_id: 1,
          menu_item_id: 2,
          variant_id: 1,
          item_name_snapshot: 'Club Sandwich (₹99) (Non-Veg)',
          qty: 2,
          base_unit_price_paise: 9900,
          addons_unit_total_paise: 0,
          unit_price_paise: 9900,
          discount_paise: 0,
          line_total_paise: 19800,
          kot_printed_qty: 2,
          notes: null,
          addons: [],
        },
      ],
      payments: [
        {
          id: 1,
          order_id: 1,
          method: 'CASH',
          amount_paise: 29700,
          cash_tendered_paise: 30000,
          reference: null,
          created_at: '2026-12-24 12:00:00',
        },
      ],
    });

    for (const widthMm of [80, 58] as const) {
      for (const gstEnabled of [true, false]) {
        const orderVariant = gstEnabled
          ? offerOrder
          : { ...offerOrder, cgst_paise: 0, sgst_paise: 0, taxable_paise: 29700 };
        const buf = formatCustomerBillEscPos(
          orderVariant,
          makeSettings({ printer_width_mm: widthMm, gst_enabled: gstEnabled, currency_symbol: 'Rs.' }),
        );
        expect(buf.includes(Buffer.from([0xe2, 0x82, 0xb9]))).toBe(false);
        const entries = extractPrintableLinesWithWidth(buf, widthMm === 58 ? 32 : 48);
        for (const entry of entries) {
          expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
        }
        const text = entries.map((e) => e.text).join('\n');
        expect(text).toContain('Chicken Lollipop (5 pcs)');
        expect(text).toContain('(Rs.99)');
        expect(text).toContain('Rs.297.00');
        if (gstEnabled) {
          expect(text).toContain('CGST 2.5%');
        } else {
          expect(text).not.toContain('CGST 2.5%');
        }
      }
    }

    // Custom ₹ glyph mode must encode (₹99) as (~99) ONCE — never double-encode ~ to -
    const rupeeBuf = formatCustomerBillEscPos(
      offerOrder,
      makeSettings({ printer_width_mm: 80, gst_enabled: true, currency_symbol: '₹' }),
    );
    expect(rupeeBuf.includes(Buffer.from([0xe2, 0x82, 0xb9]))).toBe(false);
    const rupeeEntries = extractPrintableLinesWithWidth(rupeeBuf, 48);
    for (const entry of rupeeEntries) {
      expect(entry.text.length).toBeLessThanOrEqual(entry.maxCols);
    }
    const rupeeText = rupeeEntries.map((e) => e.text).join('\n');
    expect(rupeeText).toContain('(~99)');
    expect(rupeeText).not.toContain('(-99)');
    expect(rupeeText).toContain('~297.00');
  });
});
