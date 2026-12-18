import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Download, Loader2, Printer, X } from 'lucide-react';
import { computeBusinessDate, formatCurrency } from '@retro/shared';
import type { PrintJobOutcome, SalesReportDto } from '../../shared/posApi';
import { humanizePosError } from '../utils/posUi';

export interface ReportsViewProps {
  ownerPin: string;
  businessDayCutoffHour: number;
  currencySymbol: string;
  onPrintResults?: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

const DAILY_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHLY_DATE_RE = /^(\d{4})-(\d{2})$/;

function isValidPeriod(periodType: 'DAILY' | 'MONTHLY', value: string): boolean {
  if (periodType === 'DAILY') {
    const match = DAILY_DATE_RE.exec(value);
    if (!match) return false;
    const yyyy = Number(match[1]);
    const mm = Number(match[2]);
    const dd = Number(match[3]);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
    const parsed = new Date(Date.UTC(yyyy, mm - 1, dd));
    return (
      parsed.getUTCFullYear() === yyyy &&
      parsed.getUTCMonth() + 1 === mm &&
      parsed.getUTCDate() === dd
    );
  }

  const match = MONTHLY_DATE_RE.exec(value);
  if (!match) return false;
  const mm = Number(match[2]);
  return mm >= 1 && mm <= 12;
}

function formatCutoffHour(hour: number): string {
  const safeHour = ((Math.trunc(hour) % 24) + 24) % 24;
  const period = safeHour >= 12 ? 'PM' : 'AM';
  const h12 = safeHour % 12 === 0 ? 12 : safeHour % 12;
  return `${String(h12).padStart(2, '0')}:00 ${period}`;
}

export function ReportsView({
  ownerPin,
  businessDayCutoffHour,
  currencySymbol,
  onPrintResults,
  onStatusMessage,
}: ReportsViewProps) {
  const [periodType, setPeriodType] = useState<'DAILY' | 'MONTHLY'>('DAILY');
  const [dateValue, setDateValue] = useState<string>(() =>
    computeBusinessDate(new Date(), businessDayCutoffHour),
  );
  const [monthValue, setMonthValue] = useState<string>(() =>
    computeBusinessDate(new Date(), businessDayCutoffHour).slice(0, 7),
  );
  const [report, setReport] = useState<SalesReportDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [printingZReport, setPrintingZReport] = useState(false);

  const requestIdRef = useRef(0);
  const exportLockRef = useRef(false);
  const zReportLockRef = useRef(false);

  const periodValue = periodType === 'DAILY' ? dateValue : monthValue;
  const periodValid = isValidPeriod(periodType, periodValue);

  const loadReport = useCallback(async () => {
    const reqId = ++requestIdRef.current;

    if (!isValidPeriod(periodType, periodValue)) {
      setLoading(false);
      setReport(null);
      setError(
        periodType === 'DAILY'
          ? 'Enter a valid calendar business date (YYYY-MM-DD).'
          : 'Enter a valid calendar month (YYYY-MM).',
      );
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data =
        periodType === 'DAILY'
          ? await window.posApi.getDailyReport(periodValue, ownerPin)
          : await window.posApi.getMonthlyReport(periodValue, ownerPin);
      if (reqId !== requestIdRef.current) return;
      setReport(data);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setReport(null);
      setError(humanizePosError(err, 'Failed to load report'));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [periodType, periodValue, ownerPin]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  async function handleExportCsv() {
    if (exporting || exportLockRef.current || !report) return;
    if (!isValidPeriod(periodType, periodValue)) {
      setError(
        periodType === 'DAILY'
          ? 'Enter a valid calendar business date before exporting.'
          : 'Enter a valid calendar month before exporting.',
      );
      return;
    }

    exportLockRef.current = true;
    setExporting(true);
    setError(null);
    try {
      const res = await window.posApi.exportReportCsv(periodType, periodValue, ownerPin, true);
      if (res.savedPath) {
        onStatusMessage(`Exported report to ${res.savedPath}`);
      }
    } catch (err) {
      setError(humanizePosError(err, 'CSV export failed'));
    } finally {
      exportLockRef.current = false;
      setExporting(false);
    }
  }

  async function handlePrintDailyZReport() {
    if (
      periodType !== 'DAILY' ||
      !periodValid ||
      !report ||
      printingZReport ||
      zReportLockRef.current
    ) {
      return;
    }

    zReportLockRef.current = true;
    setPrintingZReport(true);
    setError(null);
    try {
      const results = await window.posApi.printDailyZReport(periodValue, ownerPin);
      onPrintResults?.(results);
      const allOk = results.every((r) => r.ok);
      onStatusMessage(
        allOk
          ? `Printed Daily Z-Report for ${periodValue}`
          : `Daily Z-Report queued with printer error for ${periodValue}`,
      );
    } catch (err) {
      setError(humanizePosError(err, 'Failed to print Daily Z-Report'));
    } finally {
      zReportLockRef.current = false;
      setPrintingZReport(false);
    }
  }

  const directCreditNoteTotalPaise = report
    ? report.directCreditNoteTotalPaise ??
      (report.creditNotes.length > 0
        ? report.creditNotes
            .filter((cn) => cn.cgst_paise + cn.sgst_paise > 0)
            .reduce((sum, cn) => sum + cn.amount_paise, 0)
        : report.creditNoteTotalPaise)
    : 0;
  const aggregatorCreditNoteTotalPaise = report
    ? report.aggregatorCreditNoteTotalPaise ??
      Math.max(0, report.creditNoteTotalPaise - directCreditNoteTotalPaise)
    : 0;

  const netDirectTotalPaise = report ? report.directTotalPaise - directCreditNoteTotalPaise : 0;
  const netCgstPaise = report ? report.directCgstPaise - report.creditNoteCgstPaise : 0;
  const netSgstPaise = report ? report.directSgstPaise - report.creditNoteSgstPaise : 0;
  const grossGstPaise = report ? report.directCgstPaise + report.directSgstPaise : 0;
  const reversedGstPaise = report ? report.creditNoteCgstPaise + report.creditNoteSgstPaise : 0;
  const cardTotalPaise = report ? (report.cardTotalPaise ?? 0) : 0;
  const directTenderTotalPaise = report
    ? report.cashTotalPaise + report.upiTotalPaise + cardTotalPaise
    : 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FBF6EE] text-[#2B1E16] p-5 gap-4 overflow-y-auto">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-[#2B1E16]">
              Sales, Aggregator Payouts &amp; GST Reports
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full border border-[#E3D7C5] bg-[#F3EADA] px-2.5 py-0.5 text-[11px] font-medium text-[#6E5A4B] tabular-nums">
              <Clock className="w-3 h-3 text-[#D98A1F]" />
              Cutoff: {formatCutoffHour(businessDayCutoffHour)}
            </span>
            {loading && report && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1 rounded-full border border-[#D98A1F]/40 bg-[#D98A1F]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#9A5B0A]"
              >
                <Loader2 className="w-3 h-3 animate-spin" />
                Updating...
              </span>
            )}
          </div>
          <p className="text-xs text-[#6E5A4B] mt-0.5">
            Direct Cash/UPI/Card (5% GST) vs Swiggy/Zomato Sec 9(5) Gross Payouts &amp; Credit Notes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-1">
            <button
              type="button"
              onClick={() => setPeriodType('DAILY')}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                periodType === 'DAILY'
                  ? 'bg-[#D98A1F] text-[#FFFFFF]'
                  : 'text-[#6E5A4B] hover:bg-[#F3EADA]'
              }`}
            >
              Daily
            </button>
            <button
              type="button"
              onClick={() => setPeriodType('MONTHLY')}
              className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors ${
                periodType === 'MONTHLY'
                  ? 'bg-[#D98A1F] text-[#FFFFFF]'
                  : 'text-[#6E5A4B] hover:bg-[#F3EADA]'
              }`}
            >
              Monthly
            </button>
          </div>

          {periodType === 'DAILY' ? (
            <input
              type="date"
              aria-label="Report business date"
              value={dateValue}
              onChange={(e) => setDateValue(e.target.value)}
              className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1.5 text-xs text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
            />
          ) : (
            <input
              type="month"
              aria-label="Report month"
              value={monthValue}
              onChange={(e) => setMonthValue(e.target.value)}
              className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1.5 text-xs text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
            />
          )}

          <button
            type="button"
            disabled={
              periodType !== 'DAILY' ||
              printingZReport ||
              loading ||
              !periodValid ||
              !report
            }
            onClick={() => void handlePrintDailyZReport()}
            className="px-3.5 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
          >
            <Printer className="w-4 h-4" />
            {printingZReport ? 'Printing...' : 'Print Daily Z-Report'}
          </button>

          <button
            type="button"
            disabled={exporting || loading || !periodValid || !report}
            onClick={() => void handleExportCsv()}
            className="px-3.5 py-2 rounded-lg border border-[#2E7D4F]/35 bg-[#2E7D4F] hover:bg-[#256640] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
        >
          <span>{error}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
            className="rounded p-0.5 text-[#C62828] hover:bg-[#C62828]/15"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {loading && !report && (
        <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-4 py-8 text-center text-xs text-[#6E5A4B]">
          Loading report...
        </div>
      )}

      {report && (
        <div className={loading ? 'space-y-4 opacity-60 transition-opacity' : 'space-y-4'}>
          {/* 5 KPI Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
            {/* 1. Net Direct Sales */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
              <div className="text-[11px] font-semibold text-[#6E5A4B]">
                Net Direct Sales
              </div>
              <div className="text-xl font-bold text-[#2B1E16] mt-1 tabular-nums">
                {formatCurrency(netDirectTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-[#2B1E16] mt-1 tabular-nums">
                Gross: {formatCurrency(report.directTotalPaise, currencySymbol)}
                {directCreditNoteTotalPaise > 0 && (
                  <> • CN: -{formatCurrency(directCreditNoteTotalPaise, currencySymbol)}</>
                )}
              </div>
              <div className="text-[11px] text-[#6E5A4B] mt-0.5 tabular-nums">
                {report.directOrderCount} direct{' '}
                {report.directOrderCount === 1 ? 'invoice' : 'invoices'}
              </div>
            </div>

            {/* 2. Net Payable 5% GST */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
              <div className="text-[11px] font-semibold text-[#6E5A4B]">Net Payable 5% GST</div>
              <div className="text-xl font-bold text-[#D98A1F] mt-1 tabular-nums">
                {formatCurrency(report.netPayableGstPaise, currencySymbol)}
              </div>
              <div className="text-xs text-[#2B1E16] mt-1 tabular-nums">
                Net CGST {formatCurrency(netCgstPaise, currencySymbol)} + Net SGST{' '}
                {formatCurrency(netSgstPaise, currencySymbol)}
              </div>
              <div className="text-[11px] text-[#6E5A4B] mt-0.5 tabular-nums">
                Gross GST {formatCurrency(grossGstPaise, currencySymbol)} − CN{' '}
                {formatCurrency(reversedGstPaise, currencySymbol)}
              </div>
            </div>

            {/* 3. Gross Tender Collected */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
              <div className="text-[11px] font-semibold text-[#6E5A4B]">
                Gross Tender Collected
              </div>
              <div className="text-xl font-bold text-[#2E7D4F] mt-1 tabular-nums">
                {formatCurrency(directTenderTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-[#2B1E16] mt-1 space-y-0.5 tabular-nums">
                <div>
                  Cash: {formatCurrency(report.cashTotalPaise, currencySymbol)} • UPI:{' '}
                  {formatCurrency(report.upiTotalPaise, currencySymbol)}
                </div>
                <div>Card: {formatCurrency(cardTotalPaise, currencySymbol)}</div>
                {directCreditNoteTotalPaise > 0 && (
                  <div className="text-[11px] text-[#6E5A4B]">
                    Net Direct (after CN): {formatCurrency(netDirectTotalPaise, currencySymbol)}
                  </div>
                )}
              </div>
            </div>

            {/* 4. Swiggy / Zomato (Sec 9(5)) */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
              <div className="text-[11px] font-semibold text-[#6E5A4B]">
                Swiggy / Zomato Gross (Sec 9(5))
              </div>
              <div className="text-xl font-bold text-[#2B1E16] mt-1 tabular-nums">
                {formatCurrency(report.aggregatorPayoutTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-[#2B1E16] mt-1 tabular-nums">
                Swiggy ({report.swiggyOrderCount}):{' '}
                {formatCurrency(report.swiggyTotalPaise, currencySymbol)}
              </div>
              <div className="text-[11px] text-[#6E5A4B] mt-0.5 tabular-nums">
                Zomato ({report.zomatoOrderCount}):{' '}
                {formatCurrency(report.zomatoTotalPaise, currencySymbol)}
              </div>
            </div>

            {/* 5. Credit Notes / Voids */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
              <div className="text-[11px] font-semibold text-[#6E5A4B]">
                Credit Notes / Voids
              </div>
              <div className="text-xl font-bold text-[#C62828] mt-1 tabular-nums">
                {formatCurrency(report.creditNoteTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-[#2B1E16] mt-1 tabular-nums">
                Direct CN: {formatCurrency(directCreditNoteTotalPaise, currencySymbol)} • Aggregator
                CN: {formatCurrency(aggregatorCreditNoteTotalPaise, currencySymbol)}
              </div>
              <div className="text-[11px] text-[#6E5A4B] mt-0.5 tabular-nums">
                {report.voidedCount} voided {report.voidedCount === 1 ? 'invoice' : 'invoices'} • GST
                rev: {formatCurrency(reversedGstPaise, currencySymbol)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Items */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)] overflow-auto">
              <h3 className="text-sm font-bold text-[#2B1E16] mb-3">Top Selling Items</h3>
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F3EADA] text-[#6E5A4B] border-b border-[#E3D7C5] font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2">Item</th>
                    <th scope="col" className="px-3 py-2 text-right">Qty</th>
                    <th scope="col" className="px-3 py-2 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3D7C5]">
                  {report.topItems.map((item, idx) => (
                    <tr
                      key={`${item.menuItemId}-${item.variantId ?? 'base'}-${idx}`}
                      className="hover:bg-[#F3EADA]/40"
                    >
                      <td className="px-3 py-2 font-medium text-[#2B1E16]">{item.itemName}</td>
                      <td className="px-3 py-2 text-right font-semibold text-[#2B1E16] tabular-nums">
                        {item.qty}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold text-[#2E7D4F] tabular-nums">
                        {formatCurrency(item.revenuePaise, currencySymbol)}
                      </td>
                    </tr>
                  ))}
                  {report.topItems.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-3 py-6 text-center text-[#6E5A4B]">
                        No settled sales in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Credit Notes Table */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-4 shadow-[0_2px_8px_rgba(43,30,22,0.06)] overflow-auto">
              <h3 className="text-sm font-bold text-[#2B1E16] mb-3">Credit Notes</h3>
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F3EADA] text-[#6E5A4B] border-b border-[#E3D7C5] font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2">Credit Note #</th>
                    <th scope="col" className="px-3 py-2">Orig Invoice</th>
                    <th scope="col" className="px-3 py-2">Reason</th>
                    <th scope="col" className="px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3D7C5]">
                  {report.creditNotes.map((cn) => (
                    <tr key={cn.id} className="hover:bg-[#F3EADA]/40">
                      <td className="px-3 py-2 font-mono font-semibold text-[#C62828] tabular-nums">
                        {cn.credit_note_number}
                      </td>
                      <td className="px-3 py-2 font-mono text-[#6E5A4B] tabular-nums">
                        {cn.original_invoice_number}
                      </td>
                      <td className="px-3 py-2 text-[#2B1E16]">{cn.reason}</td>
                      <td className="px-3 py-2 text-right font-semibold text-[#2B1E16] tabular-nums">
                        {formatCurrency(cn.amount_paise, currencySymbol)}
                      </td>
                    </tr>
                  ))}
                  {report.creditNotes.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-[#6E5A4B]">
                        No credit notes issued in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
