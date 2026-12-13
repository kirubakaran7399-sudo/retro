import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { formatCurrency } from '@retro/shared';
import type { SalesReportDto } from '../../shared/posApi';

interface ReportsViewProps {
  currencySymbol: string;
  onStatusMessage: (msg: string) => void;
}

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ReportsView({ currencySymbol, onStatusMessage }: ReportsViewProps) {
  const [periodType, setPeriodType] = useState<'DAILY' | 'MONTHLY'>('DAILY');
  const [dateValue, setDateValue] = useState<string>(() => getTodayDateString());
  const [monthValue, setMonthValue] = useState<string>(() => getTodayDateString().slice(0, 7));
  const [report, setReport] = useState<SalesReportDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const periodValue = periodType === 'DAILY' ? dateValue : monthValue;

  const loadReport = useCallback(async () => {
    setError(null);
    try {
      const data =
        periodType === 'DAILY'
          ? await window.posApi.getDailyReport(dateValue)
          : await window.posApi.getMonthlyReport(monthValue);
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report');
    }
  }, [periodType, dateValue, monthValue]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  async function handleExportCsv() {
    setError(null);
    try {
      const res = await window.posApi.exportReportCsv(periodType, periodValue, true);
      if (res.savedPath) {
        onStatusMessage(`Exported report to ${res.savedPath}`);
      } else {
        onStatusMessage('CSV export cancelled or prepared');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed');
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Sales, Aggregator Payouts & GST Reports</h2>
          <p className="text-xs text-slate-400">
            Direct Cash/UPI (5% GST) vs Swiggy/Zomato Sec 9(5) Payouts & Credit Notes.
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
            onClick={() => void handleExportCsv()}
            className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" /> Export CSV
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

      {report && (
        <div className="space-y-4">
          {/* KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">Direct Cash + UPI</div>
              <div className="text-xl font-bold text-white mt-1">
                {formatCurrency(report.directTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-400 mt-1">
                Cash: {formatCurrency(report.cashTotalPaise, currencySymbol)} • UPI:{' '}
                {formatCurrency(report.upiTotalPaise, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">Net Payable 5% GST</div>
              <div className="text-xl font-bold text-amber-400 mt-1">
                {formatCurrency(report.netPayableGstPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-400 mt-1">
                CGST {formatCurrency(report.directCgstPaise, currencySymbol)} + SGST{' '}
                {formatCurrency(report.directSgstPaise, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">
                Swiggy / Zomato (Sec 9(5))
              </div>
              <div className="text-xl font-bold text-sky-300 mt-1">
                {formatCurrency(report.aggregatorPayoutTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-400 mt-1">
                Swiggy ({report.swiggyOrderCount}):{' '}
                {formatCurrency(report.swiggyTotalPaise, currencySymbol)} • Zomato (
                {report.zomatoOrderCount}): {formatCurrency(report.zomatoTotalPaise, currencySymbol)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="text-[11px] uppercase text-slate-400">Credit Notes (Voided)</div>
              <div className="text-xl font-bold text-rose-300 mt-1">
                {formatCurrency(report.creditNoteTotalPaise, currencySymbol)}
              </div>
              <div className="text-xs text-slate-400 mt-1">
                {report.voidedCount} voided • GST reversed:{' '}
                {formatCurrency(
                  report.creditNoteCgstPaise + report.creditNoteSgstPaise,
                  currencySymbol,
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Items */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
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
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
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
