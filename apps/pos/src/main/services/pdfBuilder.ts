import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { formatCurrency, type OrderWithItems, type RestaurantSettings, type SettledOrderResult } from '@retro/shared';

function pdfSafeCurrency(paise: number, symbol: string): string {
  const safeSymbol = symbol === '₹' || !symbol.trim() ? 'Rs.' : symbol;
  return formatCurrency(paise, safeSymbol);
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

    const money = (paise: number) => pdfSafeCurrency(paise, settings.currency_symbol);
    const left = doc.page.margins.left;
    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const pageBottom = () => doc.page.height - doc.page.margins.bottom;
    const ensureSpace = (neededHeight: number) => {
      if (doc.y > doc.page.margins.top && doc.y + neededHeight > pageBottom()) {
        doc.addPage();
      }
    };

    const drawDivider = () => {
      ensureSpace(12);
      const y = doc.y + 4;
      doc
        .moveTo(left, y)
        .lineTo(left + contentWidth, y)
        .strokeColor('#cbd5e1')
        .lineWidth(0.75)
        .stroke();
      doc.y = y + 6;
    };

    const drawKeyValue = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 9).fillColor('#0f172a');
      const labelH = doc.heightOfString(label, { width: contentWidth * 0.62 });
      const valueH = doc.heightOfString(value, { width: contentWidth * 0.38 });
      const rowH = Math.max(labelH, valueH);
      ensureSpace(rowH + 4);
      const y = doc.y;
      doc.text(label, left, y, { width: contentWidth * 0.62 });
      const afterLabelY = doc.y;
      doc.text(value, left + contentWidth * 0.62, y, {
        width: contentWidth * 0.38,
        align: 'right',
      });
      doc.y = Math.max(afterLabelY, doc.y);
      doc.moveDown(0.25);
    };

    const isAggregator = order.gst_liability === 'AGGREGATOR_SEC_9_5';
    const showGst = !isAggregator && (order.cgst_paise > 0 || order.sgst_paise > 0);

    // Header
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#0f172a').text(settings.restaurant_name, {
      align: 'center',
    });
    doc.font('Helvetica').fontSize(8.5).fillColor('#334155');
    if (settings.address) doc.text(settings.address, { align: 'center' });
    if (settings.phone) doc.text(`Phone: ${settings.phone}`, { align: 'center' });
    if (showGst && settings.gstin) doc.text(`GSTIN: ${settings.gstin}`, { align: 'center' });
    if (settings.fssai_license) doc.text(`FSSAI: ${settings.fssai_license}`, { align: 'center' });
    if (showGst) {
      const gstParts = [
        settings.sac_code.trim() ? `SAC: ${settings.sac_code.trim()}` : null,
        settings.place_of_supply.trim() ? `Place of Supply: ${settings.place_of_supply.trim()}` : null,
      ].filter(Boolean);
      if (gstParts.length > 0) {
        doc.text(gstParts.join(' | '), { align: 'center' });
      }
    }

    drawDivider();

    // Invoice Metadata
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#0f172a')
      .text(isAggregator ? 'AGGREGATOR ORDER SLIP' : showGst ? 'TAX INVOICE' : 'BILL / RECEIPT', {
        align: 'center',
      });
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(8.5).fillColor('#1e293b');
    doc.text(`Invoice No: ${order.invoice_number ?? `OPEN #${order.id}`}`);
    doc.text(`Date: ${formatDateTime(order.settled_at ?? order.created_at)} (Biz Date: ${order.business_date})`);
    const channelMeta = [
      `Channel: ${order.channel}`,
      order.table_number ? `Table: ${order.table_number}` : null,
      order.daily_token ? `Token: #${order.daily_token}` : null,
    ]
      .filter(Boolean)
      .join('  |  ');
    doc.text(channelMeta);
    if (order.customer?.name || order.customer?.phone_e164) {
      doc.text(
        `Customer: ${[order.customer.name, order.customer.phone_e164].filter(Boolean).join(' • ')}`,
      );
    }

    drawDivider();

    // Item Table Header
    const colItemW = contentWidth * 0.56;
    const colQtyW = contentWidth * 0.12;
    const colAmtW = contentWidth * 0.32;
    const headerY = doc.y;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#334155');
    doc.text('ITEM', left, headerY, { width: colItemW });
    doc.text('QTY', left + colItemW, headerY, { width: colQtyW, align: 'right' });
    doc.text('AMOUNT', left + colItemW + colQtyW, headerY, { width: colAmtW, align: 'right' });
    doc.moveDown(0.4);

    // Items
    for (const item of order.items) {
      doc.font('Helvetica-Bold').fontSize(9);
      const nameH = doc.heightOfString(item.item_name_snapshot, { width: colItemW });
      doc.font('Helvetica').fontSize(9);
      const qtyH = doc.heightOfString(String(item.qty), { width: colQtyW });
      const amtH = doc.heightOfString(money(item.line_total_paise), { width: colAmtW });
      const mainRowH = Math.max(nameH, qtyH, amtH);

      ensureSpace(mainRowH + 4);

      const itemY = doc.y;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a');
      doc.text(item.item_name_snapshot, left, itemY, { width: colItemW });
      const afterNameY = doc.y;
      doc.font('Helvetica').fontSize(9);
      doc.text(String(item.qty), left + colItemW, itemY, { width: colQtyW, align: 'right' });
      const afterQtyY = doc.y;
      doc.text(money(item.line_total_paise), left + colItemW + colQtyW, itemY, {
        width: colAmtW,
        align: 'right',
      });
      doc.y = Math.max(afterNameY, afterQtyY, doc.y);

      if (item.addons && item.addons.length > 0) {
        doc.font('Helvetica').fontSize(8).fillColor('#475569');
        for (const addon of item.addons) {
          const addonText = `  + ${addon.addon_name_snapshot} (${money(addon.price_paise * addon.qty_per_item)})`;
          const addonH = doc.heightOfString(addonText, { width: colItemW });
          ensureSpace(addonH + 2);
          doc.text(addonText, left, doc.y, { width: colItemW });
        }
      }
      if (item.notes) {
        doc.font('Helvetica-Oblique').fontSize(8).fillColor('#475569');
        const noteText = `  Note: ${item.notes}`;
        const noteH = doc.heightOfString(noteText, { width: colItemW });
        ensureSpace(noteH + 2);
        doc.text(noteText, left, doc.y, { width: colItemW });
      }
      doc.moveDown(0.2);
    }

    drawDivider();

    // Totals
    drawKeyValue('Subtotal', money(order.subtotal_paise));
    if (order.packaging_paise > 0) {
      drawKeyValue('Packaging', money(order.packaging_paise));
    }
    if (order.discount_paise > 0) {
      drawKeyValue('Discount', `-${money(order.discount_paise)}`);
    }

    if (showGst) {
      drawKeyValue('Taxable Value', money(order.taxable_paise));
      drawKeyValue('CGST (2.5%)', money(order.cgst_paise));
      drawKeyValue('SGST (2.5%)', money(order.sgst_paise));
    } else if (isAggregator) {
      doc.font('Helvetica').fontSize(8).fillColor('#475569').text(
        'GST u/s 9(5) collected and remitted by aggregator.',
      );
      doc.moveDown(0.2);
    }

    if (order.round_off_paise !== 0) {
      drawKeyValue('Round Off', money(order.round_off_paise));
    }
    drawKeyValue('GRAND TOTAL', money(order.total_paise), true);

    drawDivider();

    // Payments
    if (order.payments && order.payments.length > 0) {
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#334155').text('PAYMENTS');
      doc.moveDown(0.2);
      for (const payment of order.payments) {
        const suffix =
          payment.method === 'CASH' &&
          payment.cash_tendered_paise != null &&
          payment.cash_tendered_paise > payment.amount_paise
            ? ` (Tendered ${money(payment.cash_tendered_paise)})`
            : '';
        drawKeyValue(`${payment.method}${suffix}`, money(payment.amount_paise));
      }
      drawDivider();
    }

    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text(`Thank you for visiting ${settings.restaurant_name}!`, { align: 'center' })
      .text('Computer-generated receipt.', { align: 'center' });

    doc.end();
  });

  return finalPath;
}
