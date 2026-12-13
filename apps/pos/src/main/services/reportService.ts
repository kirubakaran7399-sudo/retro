import type Database from 'better-sqlite3';
import { formatCurrency, type CreditNote } from '@retro/shared';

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
  swiggyOrderCount: number;
  swiggyTotalPaise: number;
  zomatoOrderCount: number;
  zomatoTotalPaise: number;
  aggregatorPayoutTotalPaise: number;
  voidedCount: number;
  creditNoteTotalPaise: number;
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
      `SELECT id, credit_note_number, fy_code, business_date, original_order_id, original_invoice_number,
              amount_paise, taxable_paise, cgst_paise, sgst_paise, reason, restore_stock, approved_by_staff_id, created_at
       FROM credit_notes
       WHERE ${dateFilterSql}
       ORDER BY created_at ASC, id ASC`,
    )
    .all(dateParam) as CreditNoteRow[];

  const creditNotes: CreditNote[] = creditNoteRows.map((row) => ({
    ...row,
    restore_stock: row.restore_stock === 1,
  }));

  let creditNoteTotalPaise = 0;
  let creditNoteTaxablePaise = 0;
  let creditNoteCgstPaise = 0;
  let creditNoteSgstPaise = 0;

  for (const cn of creditNotes) {
    creditNoteTotalPaise += cn.amount_paise;
    creditNoteTaxablePaise += cn.taxable_paise;
    creditNoteCgstPaise += cn.cgst_paise;
    creditNoteSgstPaise += cn.sgst_paise;
  }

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
         COALESCE(SUM(oi.line_total_paise), 0) AS revenuePaise
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.status = 'SETTLED'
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
    swiggyOrderCount: aggregatorRow.swiggyOrderCount,
    swiggyTotalPaise: aggregatorRow.swiggyTotalPaise,
    zomatoOrderCount: aggregatorRow.zomatoOrderCount,
    zomatoTotalPaise: aggregatorRow.zomatoTotalPaise,
    aggregatorPayoutTotalPaise: paymentRow.aggregatorPayoutTotalPaise,
    voidedCount: creditNotes.length,
    creditNoteTotalPaise,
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
  return buildSalesReport(db, 'DAILY', businessDate, 'business_date = ?', businessDate);
}

/**
 * Aggregates direct sales, aggregator payouts, credit notes, and top items for a calendar month (YYYY-MM).
 */
export function getMonthlyReport(db: Database.Database, yearMonth: string): SalesReport {
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
    throw new Error(`INVALID_YEAR_MONTH: ${yearMonth}`);
  }
  return buildSalesReport(db, 'MONTHLY', yearMonth, 'business_date LIKE ?', `${yearMonth}-%`);
}

function csvCell(value: string | number): string {
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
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
export function exportReportCsv(report: SalesReport): string {
  const lines: string[] = [
    csvRow(['Section', 'Summary']),
    csvRow(['Period Type', report.periodType]),
    csvRow(['Period', report.periodValue]),
    csvRow(['Direct Settled Orders', report.directOrderCount]),
    csvRow(['Direct Gross', formatCurrency(report.directGrossPaise)]),
    csvRow(['Direct Discount', formatCurrency(report.directDiscountPaise)]),
    csvRow(['Direct Taxable', formatCurrency(report.directTaxablePaise)]),
    csvRow(['Direct CGST (2.5%)', formatCurrency(report.directCgstPaise)]),
    csvRow(['Direct SGST (2.5%)', formatCurrency(report.directSgstPaise)]),
    csvRow(['Direct Round-Off', formatCurrency(report.directRoundOffPaise)]),
    csvRow(['Direct Total', formatCurrency(report.directTotalPaise)]),
    csvRow(['Net Payable GST', formatCurrency(report.netPayableGstPaise)]),
    '',
    csvRow(['Section', 'Channels & Tenders']),
    csvRow(['Channel / Tender', 'Orders', 'Amount']),
    csvRow(['Direct Cash', '-', formatCurrency(report.cashTotalPaise)]),
    csvRow(['Direct UPI', '-', formatCurrency(report.upiTotalPaise)]),
    csvRow(['Swiggy (Sec 9(5))', report.swiggyOrderCount, formatCurrency(report.swiggyTotalPaise)]),
    csvRow(['Zomato (Sec 9(5))', report.zomatoOrderCount, formatCurrency(report.zomatoTotalPaise)]),
    csvRow([
      'Aggregator Payout Total',
      report.swiggyOrderCount + report.zomatoOrderCount,
      formatCurrency(report.aggregatorPayoutTotalPaise),
    ]),
    '',
    csvRow(['Section', 'Credit Notes']),
    csvRow(['Voided Count', report.voidedCount]),
    csvRow(['Credit Note Total', formatCurrency(report.creditNoteTotalPaise)]),
    csvRow(['Credit Note Taxable', formatCurrency(report.creditNoteTaxablePaise)]),
    csvRow(['Credit Note CGST', formatCurrency(report.creditNoteCgstPaise)]),
    csvRow(['Credit Note SGST', formatCurrency(report.creditNoteSgstPaise)]),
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
          formatCurrency(cn.amount_paise),
          formatCurrency(cn.cgst_paise),
          formatCurrency(cn.sgst_paise),
          cn.reason,
        ]),
      );
    }
  }

  lines.push('', csvRow(['Section', 'Top Items']), csvRow(['Rank', 'Item Name', 'Qty', 'Revenue']));
  report.topItems.forEach((item, index) => {
    lines.push(csvRow([index + 1, item.itemName, item.qty, formatCurrency(item.revenuePaise)]));
  });

  return lines.join('\n');
}
