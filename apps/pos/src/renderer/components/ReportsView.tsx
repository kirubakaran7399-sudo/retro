import { useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { computeBusinessDate, formatCurrency } from '@retro/shared';
import type { SalesReportDto } from '../../shared/posApi';

interface ReportsViewProps {
  ownerPin: string;
  businessDayCutoffHour: number;
  currencySymbol: string;
  onStatusMessage: (msg: string) => void;
}

const DAILY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHLY_DATE_RE = /^\d{4}-\d{2}$/;

function isValidPeriod(periodType: 'DAILY' | 'MONTHLY', value: string): boolean {
  return periodType === 'DAILY' ? DAILY_DATE_RE.test(value) : MONTHLY_DATE_RE.test(value);
}

export function ReportsView({
  ownerPin,
  businessDayCutoffHour,
  currencySymbol,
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

  const requestIdRef = useRef(0);
  const exportLockRef = useRef(false);

  const periodValue = periodType === 'DAILY' ? dateValue : monthValue;
  const periodValid = isValidPeriod(periodType, periodValue);

  const loadReport = useCallback(async () => {
    const reqId = ++requestIdRef.current;

    if (!isValidPeriod(periodType, periodValue)) {
      setLoading(false);
      setReport(null);
      setError(
        periodType === 'DAILY'
          ? 'Select a valid business date (YYYY-MM-DD).'
          : 'Select a valid month (YYYY-MM).',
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
      setError(err instanceof Error ? err.message : 'Failed to load report');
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
    if (exporting || exportLockRef.current) return;
    if (!isValidPeriod(periodType, periodValue)) {
      setError(
        periodType === 'DAILY'
          ? 'Select a valid business date before exporting.'
          : 'Select a valid month before exporting.',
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
      setError(err instanceof Error ? err.message : 'CSV export failed');
    } finally {
      exportLockRef.current = false;
      setExporting(false);
    }
  }

  const directCreditNoteTotalPaise = report
    ? report.creditNotes.length > 0
      ? report.creditNotes
          .filter((cn) => cn.cgst_paise + cn.sgst_paise > 0)
          .reduce((sum, cn) => sum + cn.amount_paise, 0)
      : report.creditNoteTotalPaise
    : 0;
  const netDirectTotalPaise = report ? report.directTotalPaise - directCreditNoteTotalPaise : 0;
  const netCgstPaise = report ? report.directCgstPaise - report.creditNoteCgstPaise : 0;
  const netSgstPaise = report ? report.directSgstPaise - report.creditNoteSgstPaise : 0;
  const grossGstPaise = report ? report.directCgstPaise + report.directSgstPaise : 0;
  const reversedGstPaise = report ? report.creditNoteCgstPaise + report.creditNoteSgstPaise : 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Sales, Aggregator Payouts & GST Reports</h2>
          <p className="text-xs text-slate-400">
            Direct Cash/UPI (5% GST) vs Swiggy/Zomato Sec 9(5) Gross Payouts & Credit Notes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-700 bg-slate-900 p-1">
            <button
              type="button"
              onClick={() => setPeriodType('DAILY')}
              className={`px-3 py-1 rounded-lg text-xs font-bold ${
                periodType === 'DAILY' ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
              }`}
            >
              Daily
            </button>
            <button
              type="button"
              onClick={() => setPeriodType('MONTHLY')}
              className={`px-3 py-1 rounded-lg text-xs font-bold ${
                periodType === 'MONTHLY' ? 'bg-amber-500 text-slate-950' : 'text-slate-300'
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
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
            />
          ) : (
            <input
              type="month"
              aria-label="Report month"
              value={monthValue}
              onChange={(e) => setMonthValue(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
            />
          )}

          <button
            type="button"
            disabled={exporting || loading || !periodValid}
            onClick={() => void handleExportCsv()}
            className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-xs font-bold text-slate-950 flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" /> {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
        >
          {error}
        </div>
      )}

      {loading && !report && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-8 text-center text-xs text-slate-400">
          Loading report...
        </div>
      )}

      {report && (
        <div className="space-y-4">
          {/* KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">
                Direct Sales (Net after CN)
              </div>
              <div className="text-xl font-bold text-white mt-1">
                {formatCurrency(netDirectTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-300 mt-1">
                Gross: {formatCurrency(report.directTotalPaise, currencySymbol)}
                {directCreditNoteTotalPaise > 0 && (
                  <> • CN: -{formatCurrency(directCreditNoteTotalPaise, currencySymbol)}</>
                )}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Gross Cash: {formatCurrency(report.cashTotalPaise, currencySymbol)} • Gross UPI:{' '}
                {formatCurrency(report.upiTotalPaise, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">Net Payable 5% GST</div>
              <div className="text-xl font-bold text-amber-400 mt-1">
                {formatCurrency(report.netPayableGstPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-300 mt-1">
                Net CGST {formatCurrency(netCgstPaise, currencySymbol)} + Net SGST{' '}
                {formatCurrency(netSgstPaise, currencySymbol)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Gross GST {formatCurrency(grossGstPaise, currencySymbol)} − CN{' '}
                {formatCurrency(reversedGstPaise, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">
                Swiggy / Zomato Gross (Sec 9(5))
              </div>
              <div className="text-xl font-bold text-sky-300 mt-1">
                {formatCurrency(report.aggregatorPayoutTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-300 mt-1">
                Swiggy ({report.swiggyOrderCount}):{' '}
                {formatCurrency(report.swiggyTotalPaise, currencySymbol)} • Zomato (
                {report.zomatoOrderCount}): {formatCurrency(report.zomatoTotalPaise, currencySymbol)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Gross invoiced payout (GST remitted by aggregator)
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">Credit Notes (Voided)</div>
              <div className="text-xl font-bold text-rose-300 mt-1">
                {formatCurrency(report.creditNoteTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-300 mt-1">
                {report.voidedCount} voided {report.voidedCount === 1 ? 'invoice' : 'invoices'}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                GST reversed: {formatCurrency(reversedGstPaise, currencySymbol)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Items */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 overflow-auto">
              <h3 className="text-sm font-bold text-white mb-3">Top Selling Items</h3>
              <table className="w-full text-xs text-left">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {report.topItems.map((item, idx) => (
                    <tr key={`${item.menuItemId}-${item.variantId ?? 'base'}-${idx}`}>
                      <td className="py-2 text-slate-200">{item.itemName}</td>
                      <td className="py-2 text-right font-semibold text-white">{item.qty}</td>
                      <td className="py-2 text-right text-amber-300">
                        {formatCurrency(item.revenuePaise, currencySymbol)}
                      </td>
                    </tr>
                  ))}
                  {report.topItems.length === 0 && (
                    <tr>
                      <td colSpan={3} className="py-6 text-center text-slate-500">
                        No settled sales in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Credit Notes Table */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 overflow-auto">
              <h3 className="text-sm font-bold text-white mb-3">Credit Notes</h3>
              <table className="w-full text-xs text-left">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2">Credit Note #</th>
                    <th className="py-2">Orig Invoice</th>
                    <th className="py-2">Reason</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {report.creditNotes.map((cn) => (
                    <tr key={cn.id}>
                      <td className="py-2 font-mono text-rose-300">{cn.credit_note_number}</td>
                      <td className="py-2 font-mono text-slate-300">
                        {cn.original_invoice_number}
                      </td>
                      <td className="py-2 text-slate-300">{cn.reason}</td>
                      <td className="py-2 text-right font-semibold text-white">
                        {formatCurrency(cn.amount_paise, currencySymbol)}
                      </td>
                    </tr>
                  ))}
                  {report.creditNotes.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500">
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
