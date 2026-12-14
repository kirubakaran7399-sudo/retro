import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Printer, X } from 'lucide-react';
import { formatCurrency, type OrderWithItems } from '@retro/shared';
import { TABLE_NUMBERS } from '../types';

interface TableGridModalProps {
  openOrders: OrderWithItems[];
  selectedTable: string | null;
  activeOpenOrder: OrderWithItems | null;
  currencySymbol: string;
  onSelectTable: (tableNumber: string, existingOrder: OrderWithItems | null) => boolean | void;
  onMoveOrMerge: (fromOrderId: number, targetTable: string) => Promise<void>;
  onPrintProforma: (orderId: number) => Promise<void>;
  onClose: () => void;
}

export function TableGridModal({
  openOrders,
  selectedTable,
  activeOpenOrder,
  currencySymbol,
  onSelectTable,
  onMoveOrMerge,
  onPrintProforma,
  onClose,
}: TableGridModalProps) {
  const [moveSourceOrder, setMoveSourceOrder] = useState<OrderWithItems | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const openByTable = new Map<string, OrderWithItems>();
  const takeawayHeldOrders: OrderWithItems[] = [];
  for (const order of openOrders) {
    if (order.channel === 'DINE_IN' && order.table_number) {
      openByTable.set(order.table_number, order);
    } else if (order.channel === 'TAKEAWAY') {
      takeawayHeldOrders.push(order);
    }
  }

  async function handleTableClick(tableNum: string) {
    setError(null);
    const existing = openByTable.get(tableNum) ?? null;
    if (moveSourceOrder) {
      if (moveSourceOrder.table_number === tableNum) {
        setMoveSourceOrder(null);
        return;
      }
      setBusy(true);
      try {
        await onMoveOrMerge(moveSourceOrder.id, tableNum);
        setMoveSourceOrder(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to move or merge table');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (onSelectTable(tableNum, existing) !== false) {
      onClose();
    }
  }

  async function handleProformaClick(orderId: number) {
    setError(null);
    setBusy(true);
    try {
      await onPrintProforma(orderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to print proforma bill');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Dine-In Tables T1 to T12"
        className="w-full max-w-3xl rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl max-h-[90vh] overflow-y-auto focus:outline-none"
      >
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-white">
              {moveSourceOrder
                ? `Move / Merge ${moveSourceOrder.table_number} → Select Target Table`
                : 'Dine-In Tables (T1–T12)'}
            </h2>
            <p className="text-xs text-slate-400">
              {moveSourceOrder
                ? 'Click any free table to move, or any occupied table to merge tabs.'
                : 'Select a free table to assign or an occupied table to load its open KOT tab.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {moveSourceOrder && (
              <button
                type="button"
                onClick={() => setMoveSourceOrder(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-600 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel Move
              </button>
            )}
            <button
              type="button"
              aria-label="Close table grid"
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
          {TABLE_NUMBERS.map((tableNum) => {
            const occupied = openByTable.get(tableNum) ?? null;
            const isSelected = selectedTable === tableNum;
            const itemCount = occupied
              ? occupied.items.reduce((sum, item) => sum + item.qty, 0)
              : 0;

            return (
              <div
                key={tableNum}
                className={`rounded-xl border p-3 flex flex-col justify-between transition ${
                  occupied
                    ? 'border-amber-500/60 bg-amber-500/10'
                    : isSelected
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-slate-700 bg-slate-800/60'
                }`}
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTableClick(tableNum)}
                  className="text-left w-full"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-base font-bold text-white">{tableNum}</span>
                    <span
                      className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full ${
                        occupied
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-slate-700 text-slate-300'
                      }`}
                    >
                      {occupied ? 'Occupied' : 'Free'}
                    </span>
                  </div>
                  {occupied ? (
                    <div className="mt-2">
                      <div className="text-sm font-bold text-amber-300">
                        {formatCurrency(occupied.total_paise, currencySymbol)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {itemCount} item{itemCount === 1 ? '' : 's'} • Token #
                        {occupied.daily_token ?? '-'}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 text-xs text-slate-400">Tap to open</div>
                  )}
                </button>

                {occupied && !moveSourceOrder && (
                  <div className="mt-3 pt-2 border-t border-slate-700/60 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleProformaClick(occupied.id)}
                      className="flex-1 flex items-center justify-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 py-1 text-[11px] text-slate-200"
                      title="Print Proforma Draft Bill"
                    >
                      <Printer className="w-3 h-3" /> Proforma
                    </button>
                    <button
                      type="button"
                      onClick={() => setMoveSourceOrder(occupied)}
                      className="flex-1 flex items-center justify-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 py-1 text-[11px] text-slate-200"
                      title="Move or Merge Table"
                    >
                      <ArrowRightLeft className="w-3 h-3" /> Move
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {activeOpenOrder && activeOpenOrder.channel === 'DINE_IN' && !moveSourceOrder && (
          <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span>
              Currently loaded: <strong className="text-white">{activeOpenOrder.table_number}</strong>
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleProformaClick(activeOpenOrder.id)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200"
              >
                Print Proforma Draft Bill
              </button>
              <button
                type="button"
                onClick={() => setMoveSourceOrder(activeOpenOrder)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                Move / Merge Current Tab
              </button>
            </div>
          </div>
        )}

        {takeawayHeldOrders.length > 0 && (
          <div className="mt-4 pt-3 border-t border-slate-800">
            <h3 className="text-xs font-semibold uppercase text-slate-400 mb-2">
              Held Takeaway Orders
            </h3>
            <div className="flex flex-wrap gap-2">
              {takeawayHeldOrders.map((held) => (
                <button
                  key={held.id}
                  type="button"
                  onClick={() => {
                    if (onSelectTable('TAKEAWAY', held) !== false) {
                      onClose();
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-amber-500"
                >
                  Token #{held.daily_token ?? held.id} •{' '}
                  {formatCurrency(held.total_paise, currencySymbol)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
