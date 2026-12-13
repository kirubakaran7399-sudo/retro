import { useCallback, useEffect, useState } from 'react';
import { Ban, Printer, RefreshCw, Search } from 'lucide-react';
import { formatCurrency } from '@retro/shared';
import type { OrderHistoryEntry, PrintJobOutcome } from '../../shared/posApi';

interface OrdersHistoryProps {
  currencySymbol: string;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

export function OrdersHistory({
  currencySymbol,
  onPrintResults,
  onStatusMessage,
}: OrdersHistoryProps) {
  const [orders, setOrders] = useState<OrderHistoryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [voidTarget, setVoidTarget] = useState<OrderHistoryEntry | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidOwnerPin, setVoidOwnerPin] = useState('');
  const [restoreStock, setRestoreStock] = useState(true);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await window.posApi.listRecentOrders({
        query: query.trim() || undefined,
        limit: 100,
      });
      setOrders(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  async function handleReprintBill(orderId: number) {
    setError(null);
    try {
      const res = await window.posApi.reprintBill(orderId);
      onPrintResults(res);
      onStatusMessage('Duplicate bill sent to printer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reprint bill');
    }
  }

  async function handleReprintKot(orderId: number, kotId: number) {
    setError(null);
    try {
      const res = await window.posApi.reprintKot(orderId, kotId);
      onPrintResults(res);
      onStatusMessage('Duplicate KOT sent to printer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reprint KOT');
    }
  }

  async function handleVoidSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!voidTarget || voiding) return;
    if (!voidReason.trim()) {
      setVoidError('Void reason is required.');
      return;
    }
    if (!voidOwnerPin.trim()) {
      setVoidError('Owner PIN is required.');
      return;
    }
    setVoiding(true);
    setVoidError(null);
    try {
      const res = await window.posApi.voidOrderWithCreditNote(
        voidTarget.id,
        voidReason.trim(),
        restoreStock,
        voidOwnerPin.trim(),
      );
      onPrintResults(res.printResults);
      onStatusMessage(`Voided with Credit Note ${res.creditNote.credit_note_number}`);
      setVoidTarget(null);
      setVoidReason('');
      setVoidOwnerPin('');
      await loadOrders();
    } catch (err) {
      setVoidError(err instanceof Error ? err.message : 'Void failed');
    } finally {
      setVoiding(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Recent Orders & Reprints</h2>
          <p className="text-xs text-slate-400">
            Reprint duplicate bills/KOTs or issue Owner-authorized GST Credit Notes.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              aria-label="Search orders"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Invoice #, table, token, phone..."
              className="rounded-xl border border-slate-700 bg-slate-900 pl-9 pr-3 py-2 text-sm text-white w-64"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadOrders()}
            className="px-3 py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-slate-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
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

      <div className="flex-1 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900/60">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-slate-400 uppercase">
            <tr>
              <th className="px-4 py-3">Invoice / Ref</th>
              <th className="px-4 py-3">Channel</th>
              <th className="px-4 py-3">Items</th>
              <th className="px-4 py-3">Payment</th>
              <th className="px-4 py-3 text-right">Total</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {orders.map((order) => (
              <tr key={order.id} className="hover:bg-slate-800/40">
                <td className="px-4 py-3 font-mono text-slate-200">
                  <div className="font-semibold">
                    {order.invoice_number ?? `OPEN #${order.id}`}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {order.business_date}
                    {order.daily_token ? ` • Token #${order.daily_token}` : ''}
                  </div>
                  {order.creditNote && (
                    <div className="text-[11px] text-rose-300">
                      CN: {order.creditNote.credit_note_number}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-200">
                  <div>{order.channel}</div>
                  {order.table_number && (
                    <div className="text-[11px] text-amber-300">{order.table_number}</div>
                  )}
                  {order.external_aggregator_id && (
                    <div className="text-[11px] text-sky-300">
                      Code: {order.external_aggregator_id}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-300 max-w-xs">
                  {order.items.map((i) => `${i.qty}x ${i.item_name_snapshot}`).join(', ')}
                </td>
                <td className="px-4 py-3 text-slate-300">
                  {(order.payments ?? []).map((p) => p.method).join(' + ') || '-'}
                </td>
                <td className="px-4 py-3 text-right font-bold text-amber-300">
                  {formatCurrency(order.total_paise, currencySymbol)}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      order.status === 'SETTLED'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : order.status === 'VOIDED'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {order.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex flex-wrap justify-end gap-1.5">
                    {order.status !== 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => void handleReprintBill(order.id)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1"
                      >
                        <Printer className="w-3 h-3" /> Reprint Bill
                      </button>
                    )}
                    {order.kots.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleReprintKot(order.id, order.kots[order.kots.length - 1].id)
                        }
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1"
                      >
                        <Printer className="w-3 h-3" /> Reprint KOT
                      </button>
                    )}
                    {order.status === 'SETTLED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setVoidTarget(order);
                          setVoidError(null);
                          setRestoreStock(true);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 flex items-center gap-1"
                      >
                        <Ban className="w-3 h-3" /> Void
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {orders.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  No orders found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {voidTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Void Order and Issue Credit Note"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
          >
            <h3 className="text-base font-bold text-white mb-1">
              Void Invoice {voidTarget.invoice_number}
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Issues sequential GST Credit Note ({formatCurrency(voidTarget.total_paise, currencySymbol)}).
            </p>
            <form onSubmit={(e) => void handleVoidSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="void-reason" className="block text-xs text-slate-300 mb-1">
                  Void Reason
                </label>
                <input
                  id="void-reason"
                  type="text"
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Wrong billing / Customer cancelled"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restoreStock}
                  onChange={(e) => setRestoreStock(e.target.checked)}
                  className="accent-amber-500"
                />
                Restore stock to inventory?
              </label>

              <div>
                <label htmlFor="void-owner-pin" className="block text-xs text-slate-300 mb-1">
                  Owner PIN
                </label>
                <input
                  id="void-owner-pin"
                  type="password"
                  inputMode="numeric"
                  value={voidOwnerPin}
                  onChange={(e) => setVoidOwnerPin(e.target.value)}
                  placeholder="Enter Owner PIN"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              {voidError && (
                <div role="alert" className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                  {voidError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVoidTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={voiding}
                  className="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-xs font-bold text-slate-950"
                >
                  {voiding ? 'Voiding...' : 'Issue Credit Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
