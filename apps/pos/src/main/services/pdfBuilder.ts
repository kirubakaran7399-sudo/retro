import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { formatCurrency, type OrderWithItems, type RestaurantSettings, type SettledOrderResult } from '@retro/shared';

function pdfSafeCurrency(paise: number, symbol: string): string {
  const safeSymbol = symbol === '₹' || !symbol.trim() ? 'Rs.' : symbol;
  return formatCurrency(paise, safeSymbol);
}

function pdfSafeText(text: string): string {
  return text.replace(/₹/g, 'Rs.');
}

function sanitizeFilenamePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'receipt';
}

function formatDateTime(iso: string | null): string {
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

function resolvePdfLogoPath(rawLogoPath: string | undefined): string | null {
  const trimmed = rawLogoPath?.trim() ?? '';
  if (!trimmed) {
    return null;
  }
  if (/\.(png|jpe?g)$/i.test(trimmed) && fs.existsSync(trimmed)) {
    return trimmed;
  }
  // Default seeded thermal logo is 1-bit BMP; pair it with the bundled color PNG on PDF receipts.
  if (/retro-receipt-logo\.bmp$/i.test(trimmed)) {
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const candidates = [
      resourcesPath ? path.join(resourcesPath, 'resources', 'retro-logo.png') : '',
      path.resolve(__dirname, '../../resources/retro-logo.png'),
      path.resolve(process.cwd(), 'resources/retro-logo.png'),
      path.resolve(process.cwd(), 'apps/pos/resources/retro-logo.png'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Generates a branded 80mm-style or A5 tax invoice PDF locally into `outDir`
 * and resolves with the absolute PDF file path.
 */
export async function buildReceiptPdf(
  orderOrResult: SettledOrderResult | OrderWithItems,
  settings: RestaurantSettings,
  outDir: string,
): Promise<string> {
  const order = 'order' in orderOrResult ? orderOrResult.order : orderOrResult;
  fs.mkdirSync(outDir, { recursive: true });

  const baseName = sanitizeFilenamePart(order.invoice_number ?? `order-${order.id}`);
  const finalPath = path.resolve(outDir, `${baseName}.pdf`);
  const tmpPath = `${finalPath}.tmp-${process.pid}-${randomUUID()}`;

  await new Promise<void>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A5',
      margin: 28,
      info: {
        Title: `${settings.restaurant_name} - ${order.invoice_number ?? `Order #${order.id}`}`,
        Author: settings.restaurant_name,
      },
    });

    const stream = fs.createWriteStream(tmpPath);
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        stream.destroy();
      } catch {
        // Ignore cleanup errors
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
      reject(err);
    };

    stream.on('error', fail);
    doc.on('error', fail);
    stream.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        // Retry brief Windows NTFS EPERM/EBUSY locks when concurrent writes replace finalPath
        for (let attempt = 0; ; attempt++) {
          try {
            fs.renameSync(tmpPath, finalPath);
            break;
          } catch (renameErr) {
            const code = (renameErr as NodeJS.ErrnoException).code;
            if (attempt < 4 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
              continue;
            }
            throw renameErr;
          }
        }
        resolve();
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    doc.pipe(stream);

    const CREAM = '#FBF6EE';
    const CREAM_DARK = '#F3EADA';
    const BORDER = '#E3D7C5';
    const ESPRESSO = '#2B1E16';
    const MUTED = '#6E5A4B';
    const AMBER = '#D98A1F';
    const GREEN = '#2E7D4F';
    const RED = '#C62828';

    const money = (paise: number) => pdfSafeCurrency(paise, settings.currency_symbol);
    const amountOnly = (paise: number) => {
      const rounded = Math.round(paise);
      const sign = rounded < 0 ? '-' : '';
      const abs = Math.abs(rounded);
      return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
    };

    const left = doc.page.margins.left;
    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const pageBottom = () => doc.page.height - doc.page.margins.bottom;
    const ensureSpace = (neededHeight: number) => {
      if (doc.y > doc.page.margins.top && doc.y + neededHeight > pageBottom()) {
        doc.addPage();
      }
    };

    const drawDivider = (color = BORDER, thickness = 0.75) => {
      ensureSpace(12);
      const y = doc.y + 3;
      doc
        .moveTo(left, y)
        .lineTo(left + contentWidth, y)
        .strokeColor(color)
        .lineWidth(thickness)
        .stroke();
      doc.y = y + 6;
    };

    const drawKeyValue = (label: string, value: string, options?: { bold?: boolean; color?: string }) => {
      const bold = options?.bold ?? false;
      const color = options?.color ?? ESPRESSO;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9.5 : 8.5).fillColor(color);
      const labelH = doc.heightOfString(label, { width: contentWidth * 0.62 });
      const valueH = doc.heightOfString(value, { width: contentWidth * 0.38 });
      const rowH = Math.max(labelH, valueH);
      ensureSpace(rowH + 4);
      const y = doc.y;
      doc.text(label, left + 8, y, { width: contentWidth * 0.62 - 8 });
      const afterLabelY = doc.y;
      doc.text(value, left + contentWidth * 0.62, y, {
        width: contentWidth * 0.38 - 8,
        align: 'right',
      });
      doc.y = Math.max(afterLabelY, doc.y);
      doc.moveDown(0.2);
    };

    const isAggregator = order.gst_liability === 'AGGREGATOR_SEC_9_5';
    const showGst = !isAggregator && (order.cgst_paise > 0 || order.sgst_paise > 0);

    // Warm Retro Header Card
    const bannerTop = doc.y;
    const contactLine = [
      settings.phone.trim() ? `Ph: ${settings.phone.trim()}` : null,
      settings.fssai_license.trim() ? `FSSAI: ${settings.fssai_license.trim()}` : null,
    ]
      .filter(Boolean)
      .join('  •  ');
    const gstLine = showGst
      ? [
          settings.gstin.trim() ? `GSTIN: ${settings.gstin.trim()}` : null,
          settings.sac_code.trim() ? `SAC: ${settings.sac_code.trim()}` : null,
          settings.place_of_supply.trim() ? settings.place_of_supply.trim() : null,
        ]
          .filter(Boolean)
          .join('  •  ')
      : '';

    const logoPath = resolvePdfLogoPath(settings.logo_path);
    const hasLogo = logoPath !== null;
    const inlineLogoSize = 24;
    const inlineLogoGap = 7;

    doc.font('Helvetica-Bold').fontSize(15);
    const singleLineTitleW = doc.widthOfString(settings.restaurant_name);
    const canPlaceLogoInline =
      hasLogo &&
      !settings.restaurant_name.includes('\n') &&
      inlineLogoSize + inlineLogoGap + singleLineTitleW <= contentWidth - 24;
    const titleH = canPlaceLogoInline
      ? Math.max(inlineLogoSize, doc.heightOfString(settings.restaurant_name, { width: contentWidth - 24 }))
      : doc.heightOfString(settings.restaurant_name, { width: contentWidth - 24 });
    doc.font('Helvetica').fontSize(8);
    const addrH = settings.address.trim()
      ? doc.heightOfString(settings.address.trim(), { width: contentWidth - 24 })
      : 0;
    const contactH = contactLine ? doc.heightOfString(contactLine, { width: contentWidth - 24 }) : 0;
    const gstH = gstLine ? doc.heightOfString(gstLine, { width: contentWidth - 24 }) : 0;
    const bannerH =
      16 + (hasLogo && !canPlaceLogoInline ? 32 : 0) + titleH + addrH + contactH + gstH + 10;

    doc.save();
    doc.roundedRect(left, bannerTop, contentWidth, bannerH, 8).fillAndStroke(CREAM, BORDER);
    doc.rect(left + 16, bannerTop, contentWidth - 32, 3).fill(AMBER);
    doc.restore();

    let cursorY = bannerTop + 12;
    if (canPlaceLogoInline && logoPath) {
      const groupW = inlineLogoSize + inlineLogoGap + singleLineTitleW;
      const startX = left + (contentWidth - groupW) / 2;
      try {
        doc.image(logoPath, startX, cursorY - 2, { fit: [inlineLogoSize, inlineLogoSize] });
      } catch {
        // Ignore unreadable image formats safely
      }
      doc
        .font('Helvetica-Bold')
        .fontSize(15)
        .fillColor(ESPRESSO)
        .text(settings.restaurant_name, startX + inlineLogoSize + inlineLogoGap, cursorY + 2, {
          lineBreak: false,
        });
      cursorY += titleH + 2;
    } else {
      if (hasLogo && logoPath) {
        try {
          doc.image(logoPath, left + contentWidth / 2 - 14, cursorY, { fit: [28, 28], align: 'center' });
          cursorY += 32;
        } catch {
          // Ignore unreadable image formats safely
        }
      }
      doc.font('Helvetica-Bold').fontSize(15).fillColor(ESPRESSO).text(settings.restaurant_name, left + 12, cursorY, {
        width: contentWidth - 24,
        align: 'center',
      });
      cursorY = doc.y + 2;
    }
    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    if (settings.address.trim()) {
      doc.text(settings.address.trim(), left + 12, cursorY, { width: contentWidth - 24, align: 'center' });
      cursorY = doc.y + 1;
    }
    if (contactLine) {
      doc.text(contactLine, left + 12, cursorY, { width: contentWidth - 24, align: 'center' });
      cursorY = doc.y + 1;
    }
    if (gstLine) {
      doc.text(gstLine, left + 12, cursorY, { width: contentWidth - 24, align: 'center' });
    }
    doc.y = bannerTop + bannerH + 10;

    // Document Title + Status Pill
    const docTitle = isAggregator
      ? 'AGGREGATOR ORDER SLIP'
      : showGst
        ? 'TAX INVOICE'
        : 'BILL / RECEIPT';
    const titleRowY = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(ESPRESSO).text(docTitle, left, titleRowY + 2, {
      width: contentWidth - 70,
    });
    const badgeLabel = order.status === 'VOIDED' ? 'VOIDED' : order.status === 'SETTLED' ? 'PAID' : order.status;
    const badgeColor = order.status === 'VOIDED' ? RED : order.status === 'SETTLED' ? GREEN : AMBER;
    doc.save();
    doc.roundedRect(left + contentWidth - 58, titleRowY, 58, 16, 8).fill(badgeColor);
    doc.restore();
    doc
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .fillColor('#FFFFFF')
      .text(badgeLabel, left + contentWidth - 58, titleRowY + 4.5, { width: 58, align: 'center' });
    doc.y = titleRowY + 22;

    // Rounded Metadata Strip
    const metaTop = doc.y;
    const metaLinesLeft = [
      `${isAggregator ? 'Ref' : 'Invoice'}: ${order.invoice_number ?? `OPEN #${order.id}`}`,
      `Mode: ${order.channel}${order.table_number ? ` (${order.table_number})` : ''}${order.daily_token ? `  •  Token #${order.daily_token}` : ''}`,
    ];
    const metaLinesRight = [
      formatDateTime(order.settled_at ?? order.created_at),
      order.customer?.name || order.customer?.phone_e164
        ? `Guest: ${[order.customer.name, order.customer.phone_e164].filter(Boolean).join(' • ')}`
        : '',
    ];
    const metaH = 34;
    doc.save();
    doc.roundedRect(left, metaTop, contentWidth, metaH, 6).fillAndStroke('#FFFFFF', BORDER);
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(8).fillColor(ESPRESSO).text(metaLinesLeft[0], left + 10, metaTop + 7, {
      width: contentWidth * 0.52,
    });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(metaLinesLeft[1], left + 10, metaTop + 19, {
      width: contentWidth * 0.54,
    });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(metaLinesRight[0], left + contentWidth * 0.5, metaTop + 7, {
      width: contentWidth * 0.5 - 10,
      align: 'right',
    });
    if (metaLinesRight[1]) {
      doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(metaLinesRight[1], left + contentWidth * 0.48, metaTop + 19, {
        width: contentWidth * 0.52 - 10,
        align: 'right',
      });
    }
    doc.y = metaTop + metaH + 10;

    // Item Table Header
    const colItemW = contentWidth * 0.52;
    const colQtyW = contentWidth * 0.10;
    const colRateW = contentWidth * 0.18;
    const colAmtW = contentWidth * 0.20;
    const headerY = doc.y;
    doc.save();
    doc.roundedRect(left, headerY, contentWidth, 18, 4).fill(CREAM_DARK);
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED);
    doc.text('ITEM', left + 8, headerY + 5.5, { width: colItemW - 8 });
    doc.text('QTY', left + colItemW, headerY + 5.5, { width: colQtyW, align: 'right' });
    doc.text('RATE', left + colItemW + colQtyW, headerY + 5.5, { width: colRateW, align: 'right' });
    doc.text('AMOUNT', left + colItemW + colQtyW + colRateW, headerY + 5.5, {
      width: colAmtW - 8,
      align: 'right',
    });
    doc.y = headerY + 22;

    // Items with alternating subtle shading
    let totalQty = 0;
    order.items.forEach((item, idx) => {
      totalQty += item.qty;
      const safeItemName = pdfSafeText(item.item_name_snapshot);
      const safeNote = item.notes ? pdfSafeText(item.notes) : null;
      doc.font('Helvetica-Bold').fontSize(8.5);
      const nameH = doc.heightOfString(safeItemName, { width: colItemW - 10 });
      const addonsH = (item.addons ?? []).reduce((sum, addon) => {
        doc.font('Helvetica').fontSize(7.5);
        return sum + doc.heightOfString(`+ ${pdfSafeText(addon.addon_name_snapshot)}`, { width: colItemW - 14 }) + 1;
      }, 0);
      const noteH = safeNote
        ? (() => {
            doc.font('Helvetica-Oblique').fontSize(7.5);
            return doc.heightOfString(`Note: ${safeNote}`, { width: colItemW - 14 }) + 1;
          })()
        : 0;
      const rowH = Math.max(16, nameH + addonsH + noteH + 6);

      ensureSpace(rowH + 4);
      const itemY = doc.y;
      if (idx % 2 === 1) {
        doc.save();
        doc.rect(left, itemY - 2, contentWidth, rowH).fill(CREAM);
        doc.restore();
      }

      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(ESPRESSO);
      doc.text(safeItemName, left + 8, itemY + 1, { width: colItemW - 10 });
      const afterNameY = doc.y;
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED);
      doc.text(String(item.qty), left + colItemW, itemY + 1, { width: colQtyW, align: 'right' });
      doc.text(amountOnly(item.unit_price_paise), left + colItemW + colQtyW, itemY + 1, {
        width: colRateW,
        align: 'right',
      });
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(ESPRESSO);
      doc.text(amountOnly(item.line_total_paise), left + colItemW + colQtyW + colRateW, itemY + 1, {
        width: colAmtW - 8,
        align: 'right',
      });

      doc.y = afterNameY;
      if (item.addons && item.addons.length > 0) {
        doc.font('Helvetica').fontSize(7.5).fillColor(MUTED);
        for (const addon of item.addons) {
          const addonQtyPrefix = addon.qty_per_item > 1 ? `${addon.qty_per_item}x ` : '';
          doc.text(`+ ${addonQtyPrefix}${pdfSafeText(addon.addon_name_snapshot)}`, left + 14, doc.y, {
            width: colItemW - 16,
          });
        }
      }
      if (safeNote) {
        doc.font('Helvetica-Oblique').fontSize(7.5).fillColor(MUTED);
        doc.text(`Note: ${safeNote}`, left + 14, doc.y, { width: colItemW - 16 });
      }
      doc.y = Math.max(doc.y + 4, itemY + rowH - 1);
    });

    drawDivider();
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(MUTED)
      .text(`Items: ${order.items.length}   •   Total Qty: ${totalQty}`, left + 8, doc.y);
    doc.moveDown(0.5);

    // Totals Section
    drawKeyValue('Subtotal', money(order.subtotal_paise));
    if (order.packaging_paise > 0) {
      drawKeyValue('Packaging', money(order.packaging_paise));
    }
    if (order.discount_paise > 0) {
      drawKeyValue('Discount', `-${money(order.discount_paise)}`, { color: GREEN });
    }

    if (showGst) {
      drawKeyValue('Taxable Value', money(order.taxable_paise), { color: MUTED });
      drawKeyValue('CGST (2.5%)', money(order.cgst_paise), { color: MUTED });
      drawKeyValue('SGST (2.5%)', money(order.sgst_paise), { color: MUTED });
    } else if (isAggregator) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(MUTED)
        .text('GST u/s 9(5) collected and remitted by aggregator.', left + 8, doc.y);
      doc.moveDown(0.3);
    }

    if (order.round_off_paise !== 0) {
      drawKeyValue('Round Off', money(order.round_off_paise), { color: MUTED });
    }

    // Highlighted Espresso Grand Total Bar
    ensureSpace(34);
    const totalBarY = doc.y + 4;
    doc.save();
    doc.roundedRect(left, totalBarY, contentWidth, 26, 6).fill(ESPRESSO);
    doc.restore();
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#FFFFFF');
    doc.text(isAggregator ? 'TOTAL' : 'GRAND TOTAL', left + 12, totalBarY + 7, {
      width: contentWidth * 0.5,
    });
    doc.text(money(order.total_paise), left + contentWidth * 0.5, totalBarY + 7, {
      width: contentWidth * 0.5 - 12,
      align: 'right',
    });
    doc.y = totalBarY + 34;

    // Payments Summary (includes UPI / Card reference + Cash tendered & change)
    if (order.payments && order.payments.length > 0) {
      ensureSpace(24 + order.payments.length * 14);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(MUTED).text('PAYMENT SUMMARY', left + 8, doc.y);
      doc.moveDown(0.25);
      for (const payment of order.payments) {
        const refText = payment.reference?.trim();
        let label = `Paid via ${payment.method}`;
        if (refText && (payment.method === 'UPI' || payment.method === 'CARD')) {
          label += `  •  Ref: ${refText}`;
        } else if (
          payment.method === 'CASH' &&
          payment.cash_tendered_paise != null &&
          payment.cash_tendered_paise > payment.amount_paise
        ) {
          const change = payment.cash_tendered_paise - payment.amount_paise;
          label += ` (Tendered ${money(payment.cash_tendered_paise)}, Change ${money(change)})`;
        }
        drawKeyValue(label, money(payment.amount_paise), { color: MUTED });
      }
      drawDivider();
    }

    // Footer + Editable Receipt Footer (Google Review / Wi-Fi / Instagram)
    const footerLines = (settings.receipt_footer ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 2);

    ensureSpace(32 + footerLines.length * 12);
    doc
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .fillColor(ESPRESSO)
      .text('Thank you! Visit again.', left, doc.y, { width: contentWidth, align: 'center' });
    if (footerLines.length > 0) {
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      for (const line of footerLines) {
        doc.text(pdfSafeText(line), left, doc.y + 1, { width: contentWidth, align: 'center' });
      }
    }
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(MUTED)
      .text(`Computer-generated receipt from ${settings.restaurant_name}.`, left, doc.y + 3, {
        width: contentWidth,
        align: 'center',
      });

    doc.end();
  });

  return finalPath;
}
