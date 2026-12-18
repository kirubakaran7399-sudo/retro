import type Database from 'better-sqlite3';
import { formatCurrency, type Channel, type CreditNote } from '@retro/shared';

export interface TopReportItem {
  menuItemId: number;
  variantId: number | null;
  itemName: string;
  qty: number;
  revenuePaise: number;
}

export interface SalesReport {
  periodType: 'DAILY' | 'MONTHLY';
  periodValue: string;
  directOrderCount: number;
  directGrossPaise: number;
  directDiscountPaise: number;
  directTaxablePaise: number;
  directCgstPaise: number;
  directSgstPaise: number;
  directRoundOffPaise: number;
  directTotalPaise: number;
  cashTotalPaise: number;
  upiTotalPaise: number;
  cardTotalPaise: number;
  swiggyOrderCount: number;
  swiggyTotalPaise: number;
  zomatoOrderCount: number;
  zomatoTotalPaise: number;
  aggregatorPayoutTotalPaise: number;
  voidedCount: number;
  creditNoteTotalPaise: number;
  directCreditNoteTotalPaise: number;
  aggregatorCreditNoteTotalPaise: number;
  creditNoteTaxablePaise: number;
  creditNoteCgstPaise: number;
  creditNoteSgstPaise: number;
  netPayableGstPaise: number;
  creditNotes: CreditNote[];
  topItems: TopReportItem[];
}

interface DirectAggRow {
  directOrderCount: number;
  directGrossPaise: number;
  directDiscountPaise: number;
  directTaxablePaise: number;
  directCgstPaise: number;
  directSgstPaise: number;
  directRoundOffPaise: number;
  directTotalPaise: number;
}

interface PaymentAggRow {
  cashTotalPaise: number;
  upiTotalPaise: number;
  cardTotalPaise: number;
  aggregatorPayoutTotalPaise: number;
}

interface AggregatorAggRow {
  swiggyOrderCount: number;
  swiggyTotalPaise: number;
  zomatoOrderCount: number;
  zomatoTotalPaise: number;
}

interface CreditNoteRow {
  id: number;
  credit_note_number: string;
  fy_code: string;
  business_date: string;
  original_order_id: number;
  original_invoice_number: string;
  amount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  reason: string;
  restore_stock: number;
  approved_by_staff_id: number;
  created_at: string;
  original_channel: Channel;
}

function buildSalesReport(
  db: Database.Database,
  periodType: 'DAILY' | 'MONTHLY',
  periodValue: string,
  dateFilterSql: string,
  dateParam: string,
): SalesReport {
  // Gross-Invoiced-minus-Credit-Notes GST accounting:
  // Include all invoiced orders (SETTLED or subsequently VOIDED) in gross sales, tenders, and gross GST
  // so credit_notes deduct voided amounts/GST exactly once without double-deduction.
  const directRow = db
    .prepare(
      `SELECT
         COUNT(*) AS directOrderCount,
         COALESCE(SUM(subtotal_paise + packaging_paise), 0) AS directGrossPaise,
         COALESCE(SUM(discount_paise), 0) AS directDiscountPaise,
         COALESCE(SUM(taxable_paise), 0) AS directTaxablePaise,
         COALESCE(SUM(cgst_paise), 0) AS directCgstPaise,
         COALESCE(SUM(sgst_paise), 0) AS directSgstPaise,
         COALESCE(SUM(round_off_paise), 0) AS directRoundOffPaise,
         COALESCE(SUM(total_paise), 0) AS directTotalPaise
       FROM orders
       WHERE status IN ('SETTLED', 'VOIDED')
         AND invoice_number IS NOT NULL
         AND channel IN ('DINE_IN', 'TAKEAWAY')
         AND ${dateFilterSql}`,
    )
    .get(dateParam) as DirectAggRow;

  const paymentRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN o.channel IN ('DINE_IN', 'TAKEAWAY') AND p.method = 'CASH' THEN p.amount_paise ELSE 0 END), 0) AS cashTotalPaise,
         COALESCE(SUM(CASE WHEN o.channel IN ('DINE_IN', 'TAKEAWAY') AND p.method = 'UPI' THEN p.amount_paise ELSE 0 END), 0) AS upiTotalPaise,
         COALESCE(SUM(CASE WHEN o.channel IN ('DINE_IN', 'TAKEAWAY') AND p.method = 'CARD' THEN p.amount_paise ELSE 0 END), 0) AS cardTotalPaise,
         COALESCE(SUM(CASE WHEN o.channel IN ('SWIGGY', 'ZOMATO') AND p.method = 'AGGREGATOR_PAYOUT' THEN p.amount_paise ELSE 0 END), 0) AS aggregatorPayoutTotalPaise
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.status IN ('SETTLED', 'VOIDED')
         AND o.invoice_number IS NOT NULL
         AND o.${dateFilterSql}`,
    )
    .get(dateParam) as PaymentAggRow;

  const aggregatorRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN channel = 'SWIGGY' THEN 1 ELSE 0 END), 0) AS swiggyOrderCount,
         COALESCE(SUM(CASE WHEN channel = 'SWIGGY' THEN total_paise ELSE 0 END), 0) AS swiggyTotalPaise,
         COALESCE(SUM(CASE WHEN channel = 'ZOMATO' THEN 1 ELSE 0 END), 0) AS zomatoOrderCount,
         COALESCE(SUM(CASE WHEN channel = 'ZOMATO' THEN total_paise ELSE 0 END), 0) AS zomatoTotalPaise
       FROM orders
       WHERE status IN ('SETTLED', 'VOIDED')
         AND invoice_number IS NOT NULL
         AND channel IN ('SWIGGY', 'ZOMATO')
         AND ${dateFilterSql}`,
    )
    .get(dateParam) as AggregatorAggRow;

  const creditNoteRows = db
    .prepare(
      `SELECT cn.id, cn.credit_note_number, cn.fy_code, cn.business_date, cn.original_order_id, cn.original_invoice_number,
              cn.amount_paise, cn.taxable_paise, cn.cgst_paise, cn.sgst_paise, cn.reason, cn.restore_stock, cn.approved_by_staff_id, cn.created_at,
              o.channel AS original_channel
       FROM credit_notes cn
       JOIN orders o ON o.id = cn.original_order_id
       WHERE cn.${dateFilterSql}
       ORDER BY cn.created_at ASC, cn.id ASC`,
    )
    .all(dateParam) as CreditNoteRow[];

  let creditNoteTotalPaise = 0;
  let directCreditNoteTotalPaise = 0;
  let aggregatorCreditNoteTotalPaise = 0;
  let creditNoteTaxablePaise = 0;
  let creditNoteCgstPaise = 0;
  let creditNoteSgstPaise = 0;

  const creditNotes: CreditNote[] = creditNoteRows.map(({ original_channel, ...row }) => {
    creditNoteTotalPaise += row.amount_paise;
    if (original_channel === 'SWIGGY' || original_channel === 'ZOMATO') {
      aggregatorCreditNoteTotalPaise += row.amount_paise;
    } else {
      directCreditNoteTotalPaise += row.amount_paise;
      creditNoteTaxablePaise += row.taxable_paise;
    }
    creditNoteCgstPaise += row.cgst_paise;
    creditNoteSgstPaise += row.sgst_paise;
    return {
      ...row,
      restore_stock: row.restore_stock === 1,
    };
  });

  const netPayableGstPaise =
    directRow.directCgstPaise +
    directRow.directSgstPaise -
    (creditNoteCgstPaise + creditNoteSgstPaise);

  const topItems = db
    .prepare(
      `SELECT
         oi.menu_item_id AS menuItemId,
         oi.variant_id AS variantId,
         oi.item_name_snapshot AS itemName,
         COALESCE(SUM(oi.qty), 0) AS qty,
         COALESCE(SUM(MAX(0, oi.line_total_paise - oi.discount_paise)), 0) AS revenuePaise
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.status = 'SETTLED'
         AND o.invoice_number IS NOT NULL
         AND o.${dateFilterSql}
       GROUP BY oi.menu_item_id, oi.variant_id, oi.item_name_snapshot
       ORDER BY qty DESC, revenuePaise DESC, itemName ASC
       LIMIT 20`,
    )
    .all(dateParam) as TopReportItem[];

  return {
    periodType,
    periodValue,
    directOrderCount: directRow.directOrderCount,
    directGrossPaise: directRow.directGrossPaise,
    directDiscountPaise: directRow.directDiscountPaise,
    directTaxablePaise: directRow.directTaxablePaise,
    directCgstPaise: directRow.directCgstPaise,
    directSgstPaise: directRow.directSgstPaise,
    directRoundOffPaise: directRow.directRoundOffPaise,
    directTotalPaise: directRow.directTotalPaise,
    cashTotalPaise: paymentRow.cashTotalPaise,
    upiTotalPaise: paymentRow.upiTotalPaise,
    cardTotalPaise: paymentRow.cardTotalPaise,
    swiggyOrderCount: aggregatorRow.swiggyOrderCount,
    swiggyTotalPaise: aggregatorRow.swiggyTotalPaise,
    zomatoOrderCount: aggregatorRow.zomatoOrderCount,
    zomatoTotalPaise: aggregatorRow.zomatoTotalPaise,
    aggregatorPayoutTotalPaise: paymentRow.aggregatorPayoutTotalPaise,
    voidedCount: creditNotes.length,
    creditNoteTotalPaise,
    directCreditNoteTotalPaise,
    aggregatorCreditNoteTotalPaise,
    creditNoteTaxablePaise,
    creditNoteCgstPaise,
    creditNoteSgstPaise,
    netPayableGstPaise,
    creditNotes,
    topItems,
  };
}

/**
 * Aggregates direct sales, aggregator payouts, credit notes, and top items for a single businessDate (YYYY-MM-DD).
 */
export function getDailyReport(db: Database.Database, businessDate: string): SalesReport {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new Error(`INVALID_BUSINESS_DATE: ${businessDate}`);
  }
  const [yyyy, mm, dd] = businessDate.split('-').map(Number);
  const parsed = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (
    parsed.getUTCFullYear() !== yyyy ||
    parsed.getUTCMonth() + 1 !== mm ||
    parsed.getUTCDate() !== dd
  ) {
    throw new Error(`INVALID_BUSINESS_DATE: ${businessDate}`);
  }
  return buildSalesReport(db, 'DAILY', businessDate, 'business_date = ?', businessDate);
}

/**
 * Aggregates direct sales, aggregator payouts, credit notes, and top items for a calendar month (YYYY-MM).
 */
export function getMonthlyReport(db: Database.Database, yearMonth: string): SalesReport {
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
    throw new Error(`INVALID_YEAR_MONTH: ${yearMonth}`);
  }
  const mm = Number(yearMonth.slice(5, 7));
  if (mm < 1 || mm > 12) {
    throw new Error(`INVALID_YEAR_MONTH: ${yearMonth}`);
  }
  return buildSalesReport(db, 'MONTHLY', yearMonth, 'business_date LIKE ?', `${yearMonth}-%`);
}

function csvCell(value: string | number): string {
  let str = String(value);
  if (/^[=+\-@\t\r]|^[\s\r\n\t]*[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(csvCell).join(',');
}

/**
 * Serializes a SalesReport into a structured CSV string with Summary, Channels & Tenders, Credit Notes, and Top Items sections.
 */
export function exportReportCsv(report: SalesReport, currencySymbol = 'Rs.'): string {
  const sym = currencySymbol || 'Rs.';
  const lines: string[] = [
    csvRow(['Section', 'Summary']),
    csvRow(['Period Type', report.periodType]),
    csvRow(['Period', report.periodValue]),
    csvRow(['Direct Invoiced Orders', report.directOrderCount]),
    csvRow(['Direct Gross', formatCurrency(report.directGrossPaise, sym)]),
    csvRow(['Direct Discount', formatCurrency(report.directDiscountPaise, sym)]),
    csvRow(['Direct Taxable', formatCurrency(report.directTaxablePaise, sym)]),
    csvRow(['Direct CGST (2.5%)', formatCurrency(report.directCgstPaise, sym)]),
    csvRow(['Direct SGST (2.5%)', formatCurrency(report.directSgstPaise, sym)]),
    csvRow(['Direct Round-Off', formatCurrency(report.directRoundOffPaise, sym)]),
    csvRow(['Direct Total', formatCurrency(report.directTotalPaise, sym)]),
    csvRow(['Net Direct Sales', formatCurrency(report.directTotalPaise - report.directCreditNoteTotalPaise, sym)]),
    csvRow(['Net Payable GST', formatCurrency(report.netPayableGstPaise, sym)]),
    '',
    csvRow(['Section', 'Channels & Tenders']),
    csvRow(['Channel / Tender', 'Orders', 'Amount']),
    csvRow(['Direct Cash', '-', formatCurrency(report.cashTotalPaise, sym)]),
    csvRow(['Direct UPI', '-', formatCurrency(report.upiTotalPaise, sym)]),
    csvRow(['Direct Card', '-', formatCurrency(report.cardTotalPaise, sym)]),
    csvRow(['Swiggy (Sec 9(5))', report.swiggyOrderCount, formatCurrency(report.swiggyTotalPaise, sym)]),
    csvRow(['Zomato (Sec 9(5))', report.zomatoOrderCount, formatCurrency(report.zomatoTotalPaise, sym)]),
    csvRow([
      'Aggregator Payout Total',
      report.swiggyOrderCount + report.zomatoOrderCount,
      formatCurrency(report.aggregatorPayoutTotalPaise, sym),
    ]),
    '',
    csvRow(['Section', 'Credit Notes']),
    csvRow(['Voided Count', report.voidedCount]),
    csvRow(['Direct Credit Notes', formatCurrency(report.directCreditNoteTotalPaise, sym)]),
    csvRow(['Aggregator Credit Notes', formatCurrency(report.aggregatorCreditNoteTotalPaise, sym)]),
    csvRow(['Credit Note Total', formatCurrency(report.creditNoteTotalPaise, sym)]),
    csvRow(['Credit Note Taxable', formatCurrency(report.creditNoteTaxablePaise, sym)]),
    csvRow(['Credit Note CGST', formatCurrency(report.creditNoteCgstPaise, sym)]),
    csvRow(['Credit Note SGST', formatCurrency(report.creditNoteSgstPaise, sym)]),
  ];

  if (report.creditNotes.length > 0) {
    lines.push(
      csvRow(['Credit Note #', 'Original Invoice #', 'Business Date', 'Amount', 'CGST', 'SGST', 'Reason']),
    );
    for (const cn of report.creditNotes) {
      lines.push(
        csvRow([
          cn.credit_note_number,
          cn.original_invoice_number,
          cn.business_date,
          formatCurrency(cn.amount_paise, sym),
          formatCurrency(cn.cgst_paise, sym),
          formatCurrency(cn.sgst_paise, sym),
          cn.reason,
        ]),
      );
    }
  }

  lines.push('', csvRow(['Section', 'Top Items']), csvRow(['Rank', 'Item Name', 'Qty', 'Revenue']));
  report.topItems.forEach((item, index) => {
    lines.push(csvRow([index + 1, item.itemName, item.qty, formatCurrency(item.revenuePaise, sym)]));
  });

  return lines.join('\n');
}
