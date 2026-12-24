import fs from 'node:fs';
import path from 'node:path';
import {
  formatCurrency,
  type Channel,
  type CreditNote,
  type Kot,
  type OrderWithItems,
  type RestaurantSettings,
} from '@retro/shared';
import type { SalesReport } from '../services/reportService';

const LINE_WIDTH = 48;
const DOUBLE_SIZE_LINE_WIDTH = 24;
const MAX_RASTER_WIDTH_PX = 576;

function getPaperMetrics(widthMm?: 80 | 58): {
  lineWidth: number;
  doubleWidth: number;
  maxRasterWidthPx: number;
} {
  return widthMm === 58
    ? { lineWidth: 32, doubleWidth: 16, maxRasterWidthPx: 384 }
    : { lineWidth: LINE_WIDTH, doubleWidth: DOUBLE_SIZE_LINE_WIDTH, maxRasterWidthPx: MAX_RASTER_WIDTH_PX };
}

const ESC_INIT = Buffer.from([0x1b, 0x40]);
const ESC_SELECT_USER_CHARSET = Buffer.from([0x1b, 0x25, 0x01]);
const RUPEE_USER_CHAR = '~';
// 12x24 Font A dot pattern for '₹' mapped to ASCII 0x7E ('~') via ESC & (3 bytes/col, MSB=top)
const ESC_DEFINE_RUPEE_CHAR = Buffer.from([
  0x1b, 0x26, 0x03, 0x7e, 0x7e, 0x0c,
  0x00, 0x00, 0x00,
  0x00, 0x00, 0x00,
  0x0c, 0xcc, 0x00,
  0x0c, 0xce, 0x00,
  0x0c, 0xcf, 0x00,
  0x0c, 0xcd, 0x80,
  0x0e, 0xd8, 0xc0,
  0x0f, 0xf8, 0x60,
  0x0d, 0xe0, 0x30,
  0x0c, 0xc0, 0x18,
  0x00, 0x00, 0x00,
  0x00, 0x00, 0x00,
]);
const ALIGN_LEFT = Buffer.from([0x1b, 0x61, 0x00]);
const ALIGN_CENTER = Buffer.from([0x1b, 0x61, 0x01]);
const BOLD_ON = Buffer.from([0x1b, 0x45, 0x01]);
const BOLD_OFF = Buffer.from([0x1b, 0x45, 0x00]);
const SIZE_NORMAL = Buffer.from([0x1d, 0x21, 0x00]);
const SIZE_DOUBLE = Buffer.from([0x1d, 0x21, 0x11]);
const FEED_AND_CUT = Buffer.from([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00]);

function formatThermalDateTime(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return iso ?? '';
  return d.toLocaleString('en-IN', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export interface FormatBillOptions {
  isDuplicate?: boolean;
  isProforma?: boolean;
  isTest?: boolean;
  logoRaster?: Buffer;
}

export interface FormatKotOptions {
  isDuplicate?: boolean;
  isTest?: boolean;
}

interface KotItemAddonPayload {
  addonId: number;
  name: string;
  qtyPerItem: number;
}

interface KotItemPayload {
  orderItemId: number;
  menuItemId: number;
  variantId: number | null;
  itemNameSnapshot: string;
  qty?: number;
  cancelledQty?: number;
  newQty?: number;
  notes?: string | null;
  addons?: KotItemAddonPayload[];
}

/**
 * Wraps text into lines no longer than `maxWidth` characters, breaking on whitespace when possible
 * and hard-splitting tokens that exceed `maxWidth`.
 */
export function wrapText(text: string, maxWidth = LINE_WIDTH): string[] {
  const width = Math.max(1, maxWidth);
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const result: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      if (word.length > width) {
        if (current) {
          result.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += width) {
          const chunk = word.slice(i, i + width);
          if (chunk.length === width && i + width < word.length) {
            result.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }

      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= width) {
        current += ` ${word}`;
      } else {
        result.push(current);
        current = word;
      }
    }

    if (current) {
      result.push(current);
    }
  }

  return result;
}

class EscPosBuilder {
  private readonly chunks: Buffer[] = [ESC_INIT];
  private readonly normalLineWidth: number;
  private readonly doubleLineWidth: number;
  private lineWidth: number;
  private useCustomRupee = false;

  constructor(printerWidthMm: 80 | 58 = 80) {
    const metrics = getPaperMetrics(printerWidthMm);
    this.normalLineWidth = metrics.lineWidth;
    this.doubleLineWidth = metrics.doubleWidth;
    this.lineWidth = metrics.lineWidth;
  }

  enableCustomRupeeGlyph(): this {
    this.useCustomRupee = true;
    this.chunks.push(ESC_DEFINE_RUPEE_CHAR, ESC_SELECT_USER_CHARSET);
    return this;
  }

  alignLeft(): this {
    this.chunks.push(ALIGN_LEFT);
    return this;
  }

  alignCenter(): this {
    this.chunks.push(ALIGN_CENTER);
    return this;
  }

  bold(on: boolean): this {
    this.chunks.push(on ? BOLD_ON : BOLD_OFF);
    return this;
  }

  doubleSize(on: boolean): this {
    this.lineWidth = on ? this.doubleLineWidth : this.normalLineWidth;
    this.chunks.push(on ? SIZE_DOUBLE : SIZE_NORMAL);
    return this;
  }

  raw(buf: Buffer): this {
    if (buf.length > 0) {
      this.chunks.push(buf);
    }
    return this;
  }

  formatPrintableText(text: string): string {
    return this.useCustomRupee
      ? text.replace(/~/g, '-').replace(/₹/g, RUPEE_USER_CHAR)
      : text.replace(/₹/g, 'Rs.');
  }

  private writeFormattedLine(normalized: string): this {
    const safe =
      normalized.length > this.lineWidth ? wrapText(normalized, this.lineWidth).join('\n') : normalized;
    this.chunks.push(Buffer.from(`${safe}\n`, 'utf8'));
    return this;
  }

  line(text = ''): this {
    return this.writeFormattedLine(this.formatPrintableText(text));
  }

  wrappedLines(text: string, prefix = '', continuationPrefix = prefix): this {
    const formatted = this.formatPrintableText(text);
    const formattedPrefix = this.formatPrintableText(prefix);
    const formattedContPrefix = this.formatPrintableText(continuationPrefix);
    const firstWidth = Math.max(1, this.lineWidth - formattedPrefix.length);
    const contWidth = Math.max(1, this.lineWidth - formattedContPrefix.length);
    const firstPass = wrapText(formatted, firstWidth);
    if (firstPass.length === 0) {
      return this;
    }
    this.writeFormattedLine(`${formattedPrefix}${firstPass[0]}`);
    if (firstPass.length > 1) {
      const rest = firstPass.slice(1).join(' ');
      for (const contLine of wrapText(rest, contWidth)) {
        this.writeFormattedLine(`${formattedContPrefix}${contLine}`);
      }
    }
    return this;
  }

  centerWrapped(text: string): this {
    const formatted = this.formatPrintableText(text);
    this.alignCenter();
    for (const l of wrapText(formatted, this.lineWidth)) {
      this.writeFormattedLine(l);
    }
    return this;
  }

  twoCol(left: string, right: string, continuationIndent = '   '): this {
    const cleanLeft = this.formatPrintableText(left.replace(/[\r\n]+/g, ' ').trim());
    const cleanRight = this.formatPrintableText(right.replace(/[\r\n]+/g, ' ').trim());
    const formattedIndent = this.formatPrintableText(continuationIndent);
    if (!cleanRight) {
      return this.wrappedLines(left.replace(/[\r\n]+/g, ' ').trim());
    }
    if (cleanLeft.length + 1 + cleanRight.length <= this.lineWidth) {
      const spaces = ' '.repeat(this.lineWidth - cleanLeft.length - cleanRight.length);
      return this.writeFormattedLine(`${cleanLeft}${spaces}${cleanRight}`);
    }

    const firstLineMax = Math.max(1, this.lineWidth - cleanRight.length - 1);
    const wrapped = wrapText(cleanLeft, firstLineMax);
    const first = wrapped[0] ?? '';
    const padCount = Math.max(1, this.lineWidth - first.length - cleanRight.length);
    this.writeFormattedLine(`${first}${' '.repeat(padCount)}${cleanRight}`);

    if (wrapped.length > 1) {
      const remaining = wrapped.slice(1).join(' ');
      const contWidth = Math.max(1, this.lineWidth - formattedIndent.length);
      for (const cont of wrapText(remaining, contWidth)) {
        this.writeFormattedLine(`${formattedIndent}${cont}`);
      }
    }
    return this;
  }

  getWidth(): number {
    return this.lineWidth;
  }

  centerBanner(label: string, fill = '='): this {
    const cleanLabel = this.formatPrintableText(label.trim());
    const text = ` ${cleanLabel} `;
    if (text.length + 2 >= this.lineWidth) {
      return this.centerWrapped(label.trim());
    }
    const remaining = this.lineWidth - text.length;
    const leftCount = Math.floor(remaining / 2);
    const rightCount = remaining - leftCount;
    return this.alignLeft().writeFormattedLine(`${fill.repeat(leftCount)}${text}${fill.repeat(rightCount)}`);
  }

  divider(char = '-'): this {
    return this.line(char.repeat(this.lineWidth));
  }

  cut(): this {
    this.chunks.push(FEED_AND_CUT);
    return this;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function isDarkColor(r: number, g: number, b: number): boolean {
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance < 128;
}

/**
 * Parses an uncompressed BMP buffer (1-bit, 8-bit, 24-bit, or 32-bit, bottom-up or top-down)
 * and encodes it as an ESC/POS `GS v 0` monochrome raster command clamped to 576px width.
 */
export function encodeMonochromeBmpToEscPos(
  bmpBuffer: Buffer,
  maxRasterWidthPx = MAX_RASTER_WIDTH_PX,
): Buffer {
  if (bmpBuffer.length < 54 || bmpBuffer.toString('ascii', 0, 2) !== 'BM') {
    throw new Error('INVALID_BMP_HEADER');
  }

  const pixelOffset = bmpBuffer.readUInt32LE(10);
  const dibHeaderSize = bmpBuffer.readUInt32LE(14);
  if (dibHeaderSize < 40 || bmpBuffer.length < 14 + dibHeaderSize) {
    throw new Error('UNSUPPORTED_BMP_DIB_HEADER');
  }
  if (pixelOffset < 14 + dibHeaderSize) {
    throw new Error('INVALID_BMP_PIXEL_OFFSET');
  }

  const width = bmpBuffer.readInt32LE(18);
  const rawHeight = bmpBuffer.readInt32LE(22);
  const planes = bmpBuffer.readUInt16LE(26);
  const bpp = bmpBuffer.readUInt16LE(28);
  const compression = bmpBuffer.readUInt32LE(30);

  if (width <= 0 || rawHeight === 0 || planes !== 1) {
    throw new Error('INVALID_BMP_DIMENSIONS');
  }
  if (compression !== 0) {
    throw new Error(`UNSUPPORTED_BMP_COMPRESSION: ${compression}`);
  }
  if (bpp !== 1 && bpp !== 8 && bpp !== 24 && bpp !== 32) {
    throw new Error(`UNSUPPORTED_BMP_BPP: ${bpp}`);
  }

  const height = Math.abs(rawHeight);
  const isTopDown = rawHeight < 0;
  const targetWidth = Math.min(width, maxRasterWidthPx);
  const rasterWidthBytes = Math.ceil(targetWidth / 8);
  const rowStrideBytes = Math.floor((bpp * width + 31) / 32) * 4;

  if (bmpBuffer.length < pixelOffset + rowStrideBytes * height) {
    throw new Error('TRUNCATED_BMP_PIXEL_DATA');
  }

  const paletteOffset = 14 + dibHeaderSize;
  const maxPaletteEntries =
    bpp <= 8 ? Math.max(0, Math.floor((pixelOffset - paletteOffset) / 4)) : 0;

  const isPaletteEntryDark = (index: number): boolean => {
    if (index < maxPaletteEntries) {
      const entryOffset = paletteOffset + index * 4;
      const b = bmpBuffer[entryOffset];
      const g = bmpBuffer[entryOffset + 1];
      const r = bmpBuffer[entryOffset + 2];
      return isDarkColor(r, g, b);
    }
    return index === 0;
  };

  const raster = Buffer.alloc(rasterWidthBytes * height, 0);

  for (let y = 0; y < height; y++) {
    const fileRow = isTopDown ? y : height - 1 - y;
    const srcRowStart = pixelOffset + fileRow * rowStrideBytes;
    const dstRowStart = y * rasterWidthBytes;

    for (let x = 0; x < targetWidth; x++) {
      let dark = false;
      if (bpp === 1) {
        const byteVal = bmpBuffer[srcRowStart + (x >> 3)];
        const bitVal = (byteVal >> (7 - (x & 7))) & 1;
        dark = isPaletteEntryDark(bitVal);
      } else if (bpp === 8) {
        const idx = bmpBuffer[srcRowStart + x];
        dark = isPaletteEntryDark(idx);
      } else {
        const step = bpp === 32 ? 4 : 3;
        const pxOffset = srcRowStart + x * step;
        const b = bmpBuffer[pxOffset];
        const g = bmpBuffer[pxOffset + 1];
        const r = bmpBuffer[pxOffset + 2];
        dark = isDarkColor(r, g, b);
      }

      if (dark) {
        raster[dstRowStart + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  const header = Buffer.from([
    0x1d,
    0x76,
    0x30,
    0x00,
    rasterWidthBytes & 0xff,
    (rasterWidthBytes >> 8) & 0xff,
    height & 0xff,
    (height >> 8) & 0xff,
  ]);

  return Buffer.concat([header, raster]);
}

/**
 * In-memory cache of ESC/POS-encoded monochrome logo rasters keyed by resolved path and file mtime.
 */
export class LogoRasterCache {
  private readonly cache = new Map<string, { mtimeMs: number; raster: Buffer }>();

  getLogoRaster(logoPath: string, maxRasterWidthPx = MAX_RASTER_WIDTH_PX): Buffer | undefined {
    const trimmed = logoPath.trim();
    if (!trimmed) {
      return undefined;
    }

    const resolved = path.resolve(trimmed);
    const cacheKey = `${resolved}::${maxRasterWidthPx}`;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      this.cache.delete(cacheKey);
      return undefined;
    }

    if (!stat.isFile()) {
      this.cache.delete(cacheKey);
      return undefined;
    }

    const existing = this.cache.get(cacheKey);
    if (existing && existing.mtimeMs === stat.mtimeMs) {
      return existing.raster;
    }

    try {
      const bmpBuf = fs.readFileSync(resolved);
      const raster = encodeMonochromeBmpToEscPos(bmpBuf, maxRasterWidthPx);
      this.cache.set(cacheKey, { mtimeMs: stat.mtimeMs, raster });
      return raster;
    } catch {
      this.cache.delete(cacheKey);
      return undefined;
    }
  }

  clear(): void {
    this.cache.clear();
  }
}

export type ValidateLogoBmpResult =
  | { ok: true; width: number; height: number }
  | { ok: false; error: string };

/**
 * Validates that `bmpPath` points to a readable uncompressed BMP supported by `encodeMonochromeBmpToEscPos`.
 */
export function validateLogoBmp(bmpPath: string): ValidateLogoBmpResult {
  const trimmed = bmpPath.trim();
  if (!trimmed) {
    return { ok: false, error: 'Logo path is required' };
  }

  const resolved = path.resolve(trimmed);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { ok: false, error: 'Logo BMP file not found' };
  }

  if (!stat.isFile()) {
    return { ok: false, error: 'Logo path is not a file' };
  }

  try {
    const buf = fs.readFileSync(resolved);
    encodeMonochromeBmpToEscPos(buf);
    const bpp = buf.readUInt16LE(28);
    if (bpp !== 1) {
      return { ok: false, error: `Logo BMP must be 1-bit monochrome (got ${bpp}-bit)` };
    }
    return {
      ok: true,
      width: buf.readInt32LE(18),
      height: Math.abs(buf.readInt32LE(22)),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function formatChannelLabel(channel: Channel, tableNumber: string | null): string {
  if (channel === 'DINE_IN') {
    if (tableNumber && tableNumber.trim()) {
      const trimmed = tableNumber.trim();
      const tableDisplay = /^t/i.test(trimmed) ? trimmed.toUpperCase() : `T${trimmed}`;
      return `DINE-IN ${tableDisplay}`;
    }
    return 'DINE-IN';
  }
  return channel;
}

function appendRestaurantHeader(
  b: EscPosBuilder,
  settings: RestaurantSettings,
  showGstDetails = true,
): void {
  b.alignCenter().bold(true);
  b.centerWrapped(settings.restaurant_name);
  b.bold(false);

  if (settings.address.trim()) {
    b.centerWrapped(settings.address);
  }
  if (settings.phone.trim()) {
    b.centerWrapped(`Ph: ${settings.phone.trim()}`);
  }
  if (showGstDetails) {
    if (settings.gstin.trim()) {
      b.centerWrapped(`GSTIN: ${settings.gstin.trim()}`);
    }
    const sac = settings.sac_code.trim();
    if (sac) {
      b.centerWrapped(`SAC: ${sac}`);
    }
    if (settings.place_of_supply.trim()) {
      b.centerWrapped(`Place of Supply: ${settings.place_of_supply.trim()}`);
    }
  }
  if (settings.fssai_license.trim()) {
    b.centerWrapped(`FSSAI: ${settings.fssai_license.trim()}`);
  }
  b.alignLeft();
}

function formatAmountOnly(paise: number): string {
  const rounded = Math.round(paise);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

function appendCustomerBillHeader(
  b: EscPosBuilder,
  settings: RestaurantSettings,
  showGstDetails = true,
): void {
  b.alignCenter().bold(true).doubleSize(true);
  b.centerWrapped(settings.restaurant_name);
  b.doubleSize(false).bold(false);

  if (settings.address.trim()) {
    b.centerWrapped(settings.address.trim());
  }
  if (settings.phone.trim()) {
    b.centerWrapped(`Ph: ${settings.phone.trim()}`);
  }
  const idParts: string[] = [];
  if (showGstDetails && settings.gstin.trim()) {
    idParts.push(`GSTIN: ${settings.gstin.trim()}`);
  }
  if (settings.fssai_license.trim()) {
    idParts.push(`FSSAI: ${settings.fssai_license.trim()}`);
  }
  if (idParts.length > 0) {
    const combined = idParts.join(' | ');
    if (combined.length <= b.getWidth()) {
      b.centerWrapped(combined);
    } else {
      for (const part of idParts) b.centerWrapped(part);
    }
  }
  if (showGstDetails) {
    const taxMetaParts: string[] = [];
    if (settings.sac_code.trim()) taxMetaParts.push(`SAC: ${settings.sac_code.trim()}`);
    if (settings.place_of_supply.trim()) taxMetaParts.push(settings.place_of_supply.trim());
    if (taxMetaParts.length > 0) {
      const combined = taxMetaParts.join(' | ');
      if (combined.length <= b.getWidth()) {
        b.centerWrapped(combined);
      } else {
        for (const part of taxMetaParts) b.centerWrapped(part);
      }
    }
  }
  b.alignLeft();
}

function appendOrderItemsSection(
  b: EscPosBuilder,
  order: OrderWithItems,
  _currencySymbol: string,
): void {
  const isNarrow = b.getWidth() < 48;
  b.divider('-');

  if (isNarrow) {
    // 58mm (32 cols): item name full-width line 1, qty x rate + amount line 2
    b.bold(true).twoCol('Item', 'Amount').bold(false);
    b.divider('-');
    for (const item of order.items) {
      const itemName = item.item_name_snapshot.replace(/[\r\n]+/g, ' ').trim();
      b.bold(true).wrappedLines(itemName).bold(false);
      const qtyRate = `  ${item.qty} x ${formatAmountOnly(item.unit_price_paise)}`;
      b.twoCol(qtyRate, formatAmountOnly(item.line_total_paise));
      for (const addon of item.addons ?? []) {
        const addonQtyPrefix = addon.qty_per_item > 1 ? `${addon.qty_per_item}x ` : '';
        b.wrappedLines(`+ ${addonQtyPrefix}${addon.addon_name_snapshot}`, '  ', '    ');
      }
      if (item.notes?.trim()) {
        b.wrappedLines(`Note: ${item.notes.trim()}`, '  ', '    ');
      }
    }
  } else {
    // 80mm (48 cols): 22 item | 5 qty | 10 rate | 11 amount = 48
    const ITEM_W = 22;
    const QTY_W = 5;
    const RATE_W = 10;
    const AMT_W = 11;
    b.bold(true)
      .line(
        `${'Item'.padEnd(ITEM_W)}${'Qty'.padStart(QTY_W)}${'Rate'.padStart(RATE_W)}${'Amount'.padStart(AMT_W)}`,
      )
      .bold(false);
    b.divider('-');

    for (const item of order.items) {
      const itemName = item.item_name_snapshot.replace(/[\r\n]+/g, ' ').trim();
      const formattedName = b.formatPrintableText(itemName);
      const qtyStr = String(item.qty).padStart(QTY_W);
      const rateStr = formatAmountOnly(item.unit_price_paise).padStart(RATE_W);
      const amtStr = formatAmountOnly(item.line_total_paise).padStart(AMT_W);
      if (formattedName.length <= ITEM_W) {
        b.line(`${itemName}${' '.repeat(ITEM_W - formattedName.length)}${qtyStr}${rateStr}${amtStr}`);
      } else {
        b.wrappedLines(itemName);
        b.line(`${' '.repeat(ITEM_W)}${qtyStr}${rateStr}${amtStr}`);
      }
      for (const addon of item.addons ?? []) {
        const addonQtyPrefix = addon.qty_per_item > 1 ? `${addon.qty_per_item}x ` : '';
        b.wrappedLines(`+ ${addonQtyPrefix}${addon.addon_name_snapshot}`, '  ', '    ');
      }
      if (item.notes?.trim()) {
        b.wrappedLines(`Note: ${item.notes.trim()}`, '  ', '    ');
      }
    }
  }

  const totalQty = order.items.reduce((sum, item) => sum + item.qty, 0);
  b.divider('-');
  b.twoCol(`Items: ${order.items.length}`, `Qty: ${totalQty}`);
  b.divider('-');
}

function appendReceiptFooter(b: EscPosBuilder, settings: RestaurantSettings): void {
  b.centerWrapped('Thank you! Visit again.');
  const footerLines = (settings.receipt_footer ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2);
  for (const line of footerLines) {
    b.centerWrapped(line);
  }
}

/**
 * Formats an 80mm (48-char Font A) ESC/POS customer bill covering Proforma,
 * Aggregator Sec 9(5) Slip, and Restaurant 5% GST Tax Invoice variants.
 */
function safeThermalCurrencySymbol(symbol: string | undefined): string {
  const trimmed = (symbol ?? '').trim();
  if (trimmed === '₹') {
    return '₹';
  }
  // 80mm ESC/POS printers default to CP437 and garble/overflow other non-ASCII symbols
  if (!trimmed || /[^\x20-\x7e]/.test(trimmed)) {
    return 'Rs.';
  }
  return trimmed;
}

export function formatCustomerBillEscPos(
  order: OrderWithItems,
  settings: RestaurantSettings,
  options: FormatBillOptions = {},
): Buffer {
  const sym = safeThermalCurrencySymbol(settings.currency_symbol);
  const b = new EscPosBuilder(settings.printer_width_mm);
  if (sym === '₹') {
    b.enableCustomRupeeGlyph();
  }

  if (options.logoRaster && options.logoRaster.length > 0) {
    b.alignCenter().raw(options.logoRaster).line();
  }

  const isProforma = Boolean(options.isProforma);
  const isAggregator = !isProforma && order.gst_liability === 'AGGREGATOR_SEC_9_5';
  const hasTax = order.cgst_paise > 0 || order.sgst_paise > 0;
  const showGst = !isAggregator && (isProforma ? settings.gst_enabled : hasTax);

  appendCustomerBillHeader(b, settings, showGst);

  if (options.isTest) {
    b.bold(true).centerWrapped('*** TEST PRINT - NOT A BILL ***').bold(false);
  }
  if (options.isDuplicate) {
    b.bold(true).centerWrapped('*** DUPLICATE ***').bold(false);
  }
  if (order.status === 'VOIDED') {
    b.bold(true).centerWrapped('*** VOIDED / CANCELLED ***').bold(false);
  }

  if (options.isTest) {
    b.bold(true).centerBanner('TEST RECEIPT', '=').bold(false);
  } else if (isProforma) {
    b.bold(true).centerBanner('*** PROFORMA / ESTIMATE ***', '=').bold(false);
    b.centerWrapped('NOT A TAX INVOICE');
  } else if (isAggregator) {
    b.bold(true).centerBanner('AGGREGATOR ORDER SLIP', '=').bold(false);
    if (order.external_aggregator_id) {
      b.bold(true)
        .doubleSize(true)
        .centerWrapped(`RIDER CODE: ${order.external_aggregator_id}`)
        .doubleSize(false)
        .bold(false);
    }
  } else {
    b.bold(true).centerBanner(showGst ? 'TAX INVOICE' : 'BILL / RECEIPT', '=').bold(false);
  }

  b.alignLeft();
  const formattedDate = formatThermalDateTime(order.settled_at ?? order.created_at);
  const isNarrow = b.getWidth() < 48;
  if (isNarrow) {
    if (!isProforma) {
      const docLabel = isAggregator ? 'Ref' : 'Inv';
      b.wrappedLines(`${docLabel}: ${order.invoice_number ?? 'PENDING'}`);
    }
    if (order.daily_token !== null) {
      b.twoCol(formattedDate, `Token #${order.daily_token}`);
    } else {
      b.wrappedLines(formattedDate);
    }
    const modeLabel = `Mode: ${formatChannelLabel(order.channel, order.table_number)}`;
    if (order.customer?.name) {
      b.twoCol(modeLabel, `Guest: ${order.customer.name}`);
    } else {
      b.wrappedLines(modeLabel);
    }
  } else {
    if (!isProforma) {
      const docLabel = isAggregator ? 'Ref' : 'Inv';
      b.twoCol(`${docLabel}: ${order.invoice_number ?? 'PENDING'}`, formattedDate);
    } else {
      b.wrappedLines(`Date: ${formattedDate}`);
    }
    const modeLabel = `Mode: ${formatChannelLabel(order.channel, order.table_number)}`;
    if (order.daily_token !== null) {
      b.twoCol(modeLabel, `Token: #${order.daily_token}`);
    } else {
      b.wrappedLines(modeLabel);
    }
    if (order.customer?.name) {
      b.wrappedLines(`Guest: ${order.customer.name}`);
    }
  }

  appendOrderItemsSection(b, order, sym);

  b.twoCol('Subtotal', formatCurrency(order.subtotal_paise, sym));
  if (order.packaging_paise > 0) {
    b.twoCol('Packaging', formatCurrency(order.packaging_paise, sym));
  }
  if (order.discount_paise > 0) {
    b.twoCol('Discount', `-${formatCurrency(order.discount_paise, sym)}`);
  }

  if (showGst) {
    b.twoCol('Taxable Value', formatCurrency(order.taxable_paise, sym));
    b.twoCol('CGST 2.5%', formatCurrency(order.cgst_paise, sym));
    b.twoCol('SGST 2.5%', formatCurrency(order.sgst_paise, sym));
  }

  if (order.round_off_paise !== 0) {
    b.twoCol('Round-off', formatCurrency(order.round_off_paise, sym));
  }
  b.divider('=');
  const totalLabel = isAggregator ? 'Total' : 'Grand Total';
  const totalStr = formatCurrency(order.total_paise, sym);
  const doubleWidth = isNarrow ? 16 : 24;
  if (totalLabel.length + 1 + totalStr.length <= doubleWidth) {
    b.bold(true).doubleSize(true).twoCol(totalLabel, totalStr).doubleSize(false).bold(false);
  } else if (`TOTAL ${totalStr}`.length <= doubleWidth) {
    b.bold(true).doubleSize(true).twoCol('TOTAL', totalStr).doubleSize(false).bold(false);
  } else {
    b.bold(true).twoCol(totalLabel, totalStr).bold(false);
  }
  b.divider('=');

  if (!isProforma && !isAggregator && (order.payments?.length ?? 0) > 0) {
    for (const payment of order.payments ?? []) {
      const refText = payment.reference?.trim();
      const payLabel =
        refText && (payment.method === 'UPI' || payment.method === 'CARD')
          ? `Paid (${payment.method} - ${refText})`
          : `Paid (${payment.method})`;
      b.twoCol(payLabel, formatCurrency(payment.amount_paise, sym));
      if (payment.method === 'CASH' && payment.cash_tendered_paise != null) {
        b.twoCol('  Cash Tendered', formatCurrency(payment.cash_tendered_paise, sym));
        const changePaise = Math.max(0, payment.cash_tendered_paise - payment.amount_paise);
        if (changePaise > 0) {
          b.twoCol('  Change', formatCurrency(changePaise, sym));
        }
      }
    }
    b.divider('-');
  }

  if (isAggregator) {
    b.centerWrapped('Settled via Platform Payout');
    b.centerWrapped('(GST u/s 9(5) by Platform)');
  } else {
    appendReceiptFooter(b, settings);
  }

  return b.alignLeft().cut().toBuffer();
}

function parseKotItems(itemsJson: string): KotItemPayload[] {
  try {
    const parsed = JSON.parse(itemsJson);
    return Array.isArray(parsed) ? (parsed as KotItemPayload[]) : [];
  } catch {
    return [];
  }
}

/**
 * Formats an 80mm (48-char Font A) ESC/POS Kitchen Order Ticket (ORDER or CANCEL KOT).
 */
export function formatKotEscPos(
  kot: Kot,
  order: Pick<
    OrderWithItems,
    'channel' | 'order_mode' | 'table_number' | 'daily_token' | 'external_aggregator_id'
  >,
  settings: RestaurantSettings,
  options: FormatKotOptions = {},
): Buffer {
  const b = new EscPosBuilder(settings.printer_width_mm);

  if (options.isTest) {
    b.bold(true).centerWrapped('*** TEST KOT - NOT FOR KITCHEN ***').bold(false);
  }
  if (options.isDuplicate) {
    b.bold(true).centerWrapped('*** DUPLICATE ***').bold(false);
  }

  b.bold(true);
  if (kot.kot_type === 'CANCEL') {
    b.centerWrapped(`*** CANCEL KOT #${kot.kot_number_daily} ***`);
  } else {
    b.centerWrapped(`KOT #${kot.kot_number_daily}`);
  }
  b.bold(false).alignLeft().divider('=');

  b.bold(true).wrappedLines(`Channel: ${formatChannelLabel(order.channel, order.table_number)}`).bold(false);
  if (order.daily_token !== null) {
    b.bold(true).wrappedLines(`Token: #${order.daily_token}`).bold(false);
  }
  if (
    (order.channel === 'SWIGGY' || order.channel === 'ZOMATO') &&
    order.external_aggregator_id
  ) {
    b.bold(true)
      .doubleSize(true)
      .wrappedLines(`RIDER CODE: ${order.external_aggregator_id}`)
      .doubleSize(false)
      .bold(false);
  }
  b.wrappedLines(`Time: ${formatThermalDateTime(kot.printed_at)}`);

  if (kot.kot_type === 'CANCEL' && kot.cancel_reason) {
    b.divider('-');
    b.bold(true).wrappedLines(`Reason: ${kot.cancel_reason}`).bold(false);
  }

  b.divider('-');
  const items = parseKotItems(kot.items_json);
  for (const item of items) {
    const qtyLabel =
      kot.kot_type === 'CANCEL'
        ? `CANCEL ${item.cancelledQty ?? item.qty ?? 1}x`
        : `${item.qty ?? 1}x`;
    b.bold(true).wrappedLines(`${qtyLabel} ${item.itemNameSnapshot}`, '', '   ').bold(false);

    for (const addon of item.addons ?? []) {
      const addonQtyPrefix = addon.qtyPerItem > 1 ? `${addon.qtyPerItem}x ` : '';
      b.wrappedLines(`+ ${addonQtyPrefix}${addon.name}`, '  ', '    ');
    }

    if (item.notes) {
      b.wrappedLines(`Note: ${item.notes}`, '  ', '    ');
    }
  }

  b.divider('=');
  return b.cut().toBuffer();
}

/**
 * Formats an 80mm (48-char Font A) ESC/POS GST Credit Note slip for voided invoices.
 */
export function formatCreditNoteEscPos(
  creditNote: CreditNote,
  order: OrderWithItems,
  settings: RestaurantSettings,
  options: { isDuplicate?: boolean } = {},
): Buffer {
  const sym = safeThermalCurrencySymbol(settings.currency_symbol);
  const b = new EscPosBuilder(settings.printer_width_mm);
  if (sym === '₹') {
    b.enableCustomRupeeGlyph();
  }

  const isAggregator =
    order.gst_liability === 'AGGREGATOR_SEC_9_5' ||
    order.channel === 'SWIGGY' ||
    order.channel === 'ZOMATO';
  const showGst = !isAggregator && (creditNote.cgst_paise > 0 || creditNote.sgst_paise > 0);

  appendRestaurantHeader(b, settings, showGst);
  b.divider('=');
  if (options.isDuplicate) {
    b.bold(true).centerWrapped('*** DUPLICATE ***').bold(false);
  }
  b.bold(true).centerWrapped('*** CREDIT NOTE ***').bold(false);
  b.alignLeft().divider('-');

  b.wrappedLines(`Credit Note: ${creditNote.credit_note_number}`);
  b.wrappedLines(`Original Invoice: ${creditNote.original_invoice_number}`);
  b.wrappedLines(`Date: ${formatThermalDateTime(creditNote.created_at)}`);
  b.wrappedLines(`Channel: ${formatChannelLabel(order.channel, order.table_number)}`);
  b.wrappedLines(`Reason: ${creditNote.reason}`);
  b.wrappedLines(`Stock Restored: ${creditNote.restore_stock ? 'YES' : 'NO'}`);

  b.divider('-');
  if (showGst) {
    b.twoCol('Taxable Value', formatCurrency(creditNote.taxable_paise, sym));
    b.twoCol('CGST 2.5%', formatCurrency(creditNote.cgst_paise, sym));
    b.twoCol('SGST 2.5%', formatCurrency(creditNote.sgst_paise, sym));
    b.divider('-');
  }
  b.bold(true).twoCol('Credit Total', formatCurrency(creditNote.amount_paise, sym)).bold(false);
  if (isAggregator) {
    b.centerWrapped('(GST u/s 9(5) by Platform)');
  }
  b.divider('=');

  return b.cut().toBuffer();
}

/**
 * Formats an 80mm (48-char Font A) ESC/POS Daily Z-Report summary with tender/GST/CN splits and Top Items.
 */
export function formatDailyZReportEscPos(
  report: SalesReport,
  settings: RestaurantSettings,
): Buffer {
  const sym = safeThermalCurrencySymbol(settings.currency_symbol);
  const b = new EscPosBuilder(settings.printer_width_mm);
  if (sym === '₹') {
    b.enableCustomRupeeGlyph();
  }

  const showGst =
    settings.gst_enabled ||
    report.directCgstPaise > 0 ||
    report.directSgstPaise > 0 ||
    report.creditNoteCgstPaise > 0 ||
    report.creditNoteSgstPaise > 0;

  appendRestaurantHeader(b, settings, showGst);
  b.divider('=');
  b.bold(true).centerWrapped('DAILY Z-REPORT').bold(false);
  b.alignLeft().divider('-');

  b.wrappedLines(`Business Date: ${report.periodValue}`);
  b.wrappedLines(`Generated: ${formatThermalDateTime()}`);
  b.divider('-');

  b.bold(true).line(showGst ? 'DIRECT SALES & GST (5%)' : 'DIRECT SALES').bold(false);
  b.twoCol('Direct Orders', String(report.directOrderCount));
  b.twoCol('Gross Sales', formatCurrency(report.directGrossPaise, sym));
  if (report.directDiscountPaise > 0) {
    b.twoCol('Discounts', `-${formatCurrency(report.directDiscountPaise, sym)}`);
  }
  if (showGst) {
    b.twoCol('Taxable Value', formatCurrency(report.directTaxablePaise, sym));
    b.twoCol('CGST 2.5%', formatCurrency(report.directCgstPaise, sym));
    b.twoCol('SGST 2.5%', formatCurrency(report.directSgstPaise, sym));
  }
  b.twoCol('Round-off', formatCurrency(report.directRoundOffPaise, sym));
  b.bold(true).twoCol('Direct Total', formatCurrency(report.directTotalPaise, sym)).bold(false);

  b.divider('-');
  b.bold(true).line('TENDERS & AGGREGATORS').bold(false);
  b.twoCol('Cash', formatCurrency(report.cashTotalPaise, sym));
  b.twoCol('UPI', formatCurrency(report.upiTotalPaise, sym));
  b.twoCol('Card', formatCurrency(report.cardTotalPaise, sym));
  b.twoCol(`Swiggy (${report.swiggyOrderCount})`, formatCurrency(report.swiggyTotalPaise, sym));
  b.twoCol(`Zomato (${report.zomatoOrderCount})`, formatCurrency(report.zomatoTotalPaise, sym));
  b.twoCol('Aggregator Payout', formatCurrency(report.aggregatorPayoutTotalPaise, sym));

  b.divider('-');
  b.bold(true).line(showGst ? 'CREDIT NOTES & NET GST' : 'CREDIT NOTES').bold(false);
  b.twoCol('Voided Orders', String(report.voidedCount));
  b.twoCol('Direct Credit Notes', formatCurrency(report.directCreditNoteTotalPaise, sym));
  b.twoCol('Aggregator CN', formatCurrency(report.aggregatorCreditNoteTotalPaise, sym));
  b.twoCol('Total Credit Notes', formatCurrency(report.creditNoteTotalPaise, sym));
  if (showGst) {
    b.twoCol('CN GST Reversal', formatCurrency(report.creditNoteCgstPaise + report.creditNoteSgstPaise, sym));
    b.divider('-');
    b.bold(true).twoCol('Net Payable GST', formatCurrency(report.netPayableGstPaise, sym)).bold(false);
  }

  if (report.topItems.length > 0) {
    b.divider('-');
    b.bold(true).line('TOP ITEMS').bold(false);
    for (const item of report.topItems) {
      b.twoCol(`${item.qty}x ${item.itemName}`, formatCurrency(item.revenuePaise, sym));
    }
  }

  b.divider('=');
  return b.cut().toBuffer();
}
