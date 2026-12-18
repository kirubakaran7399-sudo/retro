import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Clock, Printer, X } from 'lucide-react';
import { formatCurrency, type OrderWithItems } from '@retro/shared';
import { TABLE_NUMBERS } from '../types';
import { useDialogFocusTrap } from '../utils/posUi';

const UI_CURRENCY = '₹';

interface TableGridModalProps {
  openOrders: OrderWithItems[];
  selectedTable: string | null;
  activeOpenOrder: OrderWithItems | null;
  activeOrderHasUnsavedEdits?: boolean;
  currencySymbol?: string;
  onSelectTable: (tableNumber: string, existingOrder: OrderWithItems | null) => boolean | void;
  onMoveOrMerge: (fromOrderId: number, targetTable: string) => Promise<void>;
  onPrintProforma: (orderId: number) => Promise<void>;
  onSaveActiveOrder?: () => Promise<OrderWithItems | null>;
  onClose: () => void;
}

function formatElapsedTime(createdAt: string, nowMs: number): string {
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return '';
  const diffMins = Math.max(0, Math.floor((nowMs - parsed) / 60_000));
  if (diffMins < 60) return `${diffMins}m`;
  const hrs = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

export function TableGridModal({
  openOrders,
  selectedTable,
  activeOpenOrder,
  activeOrderHasUnsavedEdits = false,
  onSelectTable,
  onMoveOrMerge,
  onPrintProforma,
  onSaveActiveOrder,
  onClose,
}: TableGridModalProps) {
  const [moveSourceOrder, setMoveSourceOrder] = useState<OrderWithItems | null>(null);
  const [pendingMergeTarget, setPendingMergeTarget] = useState<{
    source: OrderWithItems;
    target: OrderWithItems;
  } | null>(null);
  const [pendingProformaOrder, setPendingProformaOrder] = useState<OrderWithItems | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const mutatingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useDialogFocusTrap(dialogRef);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      // Only block Esc during destructive DB mutations (move/merge or saving active tab), not background proforma prints
      if (mutatingRef.current) return;
      if (pendingMergeTarget) {
        setPendingMergeTarget(null);
      } else if (pendingProformaOrder) {
        setPendingProformaOrder(null);
      } else if (moveSourceOrder) {
        setMoveSourceOrder(null);
      } else {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [moveSourceOrder, pendingMergeTarget, pendingProformaOrder]);

  const openByTable = new Map<string, OrderWithItems>();
  for (const order of openOrders) {
    if (order.channel === 'DINE_IN' && order.table_number) {
      openByTable.set(order.table_number, order);
    }
  }

  function setBusyState(next: boolean) {
    busyRef.current = next;
    setBusy(next);
  }

  async function executeMoveOrMerge(fromOrderId: number, targetTable: string) {
    setError(null);
    mutatingRef.current = true;
    setBusyState(true);
    try {
      await onMoveOrMerge(fromOrderId, targetTable);
      setMoveSourceOrder(null);
      setPendingMergeTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to move or merge table');
    } finally {
      mutatingRef.current = false;
      setBusyState(false);
    }
  }

  async function handleTableClick(tableNum: string) {
    if (busyRef.current) return;
    setError(null);
    const existing = openByTable.get(tableNum) ?? null;

    if (moveSourceOrder) {
      if (moveSourceOrder.table_number === tableNum) {
        setMoveSourceOrder(null);
        setPendingMergeTarget(null);
        return;
      }
      if (existing) {
        setPendingMergeTarget({ source: moveSourceOrder, target: existing });
        return;
      }
      await executeMoveOrMerge(moveSourceOrder.id, tableNum);
      return;
    }

    if (onSelectTable(tableNum, existing) !== false) {
      onClose();
    }
  }

  async function handleProformaClick(order: OrderWithItems) {
    if (busyRef.current) return;
    setError(null);
    if (activeOpenOrder?.id === order.id && activeOrderHasUnsavedEdits) {
      setPendingProformaOrder(order);
      return;
    }
    setBusyState(true);
    try {
      await onPrintProforma(order.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to print proforma bill');
    } finally {
      setBusyState(false);
    }
  }

  function handlePayFirstClick() {
    if (mutatingRef.current) return;
    setError(null);
    // shortcut: TableGridModalProps types tableNumber as string while PosBilling.handleSelectTableOrHeld accepts null at runtime
    if (onSelectTable(null as unknown as string, null) !== false) {
      onClose();
    }
  }

  async function handleProformaWithSave(saveFirst: boolean) {
    if (!pendingProformaOrder || busyRef.current) return;
    const targetOrderId = pendingProformaOrder.id;
    setError(null);
    if (saveFirst && onSaveActiveOrder) {
      mutatingRef.current = true;
    }
    setBusyState(true);
    try {
      if (saveFirst && onSaveActiveOrder) {
        const saved = await onSaveActiveOrder();
        if (!saved) {
          return;
        }
      }
      mutatingRef.current = false;
      await onPrintProforma(targetOrderId);
      setPendingProformaOrder(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to print proforma bill');
    } finally {
      mutatingRef.current = false;
      setBusyState(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-[1px] p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Dine-In Tables T1 to T12"
        className="w-full max-w-3xl rounded-[12px] border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_12px_36px_rgba(43,30,22,0.16)] max-h-[90vh] overflow-y-auto focus:outline-none text-[#2B1E16]"
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#E3D7C5] mb-4">
          <div>
            <h2 className="text-lg font-bold text-[#2B1E16]">
              {moveSourceOrder
                ? `Move / Merge ${moveSourceOrder.table_number} → Select Target Table`
                : 'Dine-In Tables (T1–T12)'}
            </h2>
            <p className="text-xs text-[#6E5A4B] mt-0.5">
              {moveSourceOrder
                ? 'Select a free table to move, or an occupied table to merge tabs.'
                : 'Tap a free table to start or a running table to load its open KOT tab.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {moveSourceOrder && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMoveSourceOrder(null);
                  setPendingMergeTarget(null);
                }}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/60 disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
              >
                Cancel Move
              </button>
            )}
            <button
              type="button"
              aria-label="Close table grid"
              disabled={busy}
              onClick={() => {
                if (!busy) onClose();
              }}
              className="w-8 h-8 rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] disabled:opacity-45 text-[#6E5A4B] hover:text-[#2B1E16] flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 rounded-[8px] bg-[#C62828]/10 border border-[#C62828]/35 px-3 py-2 text-xs font-medium text-[#C62828]"
          >
            {error}
          </div>
        )}

        {pendingMergeTarget && (
          <div
            role="region"
            aria-label="Confirm table merge"
            className="mb-4 rounded-[8px] border border-[#D98A1F] bg-[#D98A1F]/12 p-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="text-xs text-[#2B1E16]">
              <span className="font-bold">
                Merge {pendingMergeTarget.source.table_number} (
                <span className="tabular-nums">
                  {formatCurrency(pendingMergeTarget.source.total_paise, UI_CURRENCY)}
                </span>
                ) into {pendingMergeTarget.target.table_number} (
                <span className="tabular-nums">
                  {formatCurrency(pendingMergeTarget.target.total_paise, UI_CURRENCY)}
                </span>
                )?
              </span>{' '}
              <span className="text-[#6E5A4B]">
                All items and printed KOTs will be combined under {pendingMergeTarget.target.table_number}.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingMergeTarget(null)}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void executeMoveOrMerge(
                    pendingMergeTarget.source.id,
                    pendingMergeTarget.target.table_number!,
                  )
                }
                className="px-3.5 py-1.5 rounded-[8px] bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-45 text-xs font-bold text-[#FFFFFF]"
              >
                {busy ? 'Merging...' : 'Confirm Merge'}
              </button>
            </div>
          </div>
        )}

        {pendingProformaOrder && (
          <div
            role="region"
            aria-label="Unsaved cart changes for proforma"
            className="mb-4 rounded-[8px] border border-[#D98A1F] bg-[#F3EADA] p-3 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="text-xs text-[#2B1E16]">
              <span className="font-bold">
                Table {pendingProformaOrder.table_number} has unsaved cart edits.
              </span>{' '}
              <span className="text-[#6E5A4B]">
                Save tab & send KOT first so the Proforma Draft Bill reflects all items, or print the last saved tab.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingProformaOrder(null)}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#FBF6EE] disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleProformaWithSave(false)}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#FBF6EE] disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
              >
                Print Saved Only
              </button>
              {onSaveActiveOrder && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleProformaWithSave(true)}
                  className="px-3.5 py-1.5 rounded-[8px] bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-45 text-xs font-bold text-[#FFFFFF]"
                >
                  {busy ? 'Saving...' : 'Save Tab & Print Proforma'}
                </button>
              )}
            </div>
          </div>
        )}

        {!moveSourceOrder && (
          <div className="mb-3">
            <button
              type="button"
              disabled={busy}
              onClick={handlePayFirstClick}
              className={`w-full rounded-[8px] border px-3 py-2 text-left transition-all duration-150 flex items-center justify-between gap-2 disabled:opacity-45 ${
                selectedTable === null && !activeOpenOrder
                  ? 'border-[#2E7D4F] bg-[#2E7D4F]/14 ring-2 ring-[#2E7D4F]/25'
                  : 'border-[#E3D7C5] bg-[#FBF6EE] hover:border-[#2E7D4F] hover:bg-[#2E7D4F]/8'
              }`}
            >
              <div>
                <span className="text-sm font-bold text-[#2B1E16]">Pay-First (No Table)</span>
                <span className="ml-2 text-xs text-[#6E5A4B]">
                  Counter Dine-In without table assignment
                </span>
              </div>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-[#2E7D4F]/15 text-[#2E7D4F] shrink-0">
                Pay-First
              </span>
            </button>
          </div>
        )}

        <div className="grid grid-cols-4 gap-2.5 sm:gap-3">
          {TABLE_NUMBERS.map((tableNum) => {
            const occupied = openByTable.get(tableNum) ?? null;
            const isSelected = selectedTable === tableNum;
            const isMoveSource = moveSourceOrder?.id === occupied?.id;
            const itemCount = occupied
              ? occupied.items.reduce((sum, item) => sum + item.qty, 0)
              : 0;
            const elapsed = occupied ? formatElapsedTime(occupied.created_at, nowMs) : '';

            return (
              <div
                key={tableNum}
                className={`min-h-[128px] rounded-[8px] border p-3 flex flex-col justify-between transition-all duration-150 ${
                  isMoveSource
                    ? 'border-[#B83B2A] bg-[#B83B2A]/8 ring-2 ring-[#B83B2A]/25'
                    : occupied
                      ? `border-[#D98A1F]/70 bg-[#D98A1F]/10 ${
                          isSelected ? 'ring-2 ring-[#D98A1F]/35' : 'hover:border-[#D98A1F]'
                        }`
                      : isSelected
                        ? 'border-[#2E7D4F] bg-[#2E7D4F]/14 ring-2 ring-[#2E7D4F]/25'
                        : 'border-[#2E7D4F]/35 bg-[#2E7D4F]/8 hover:border-[#2E7D4F] hover:bg-[#2E7D4F]/12'
                }`}
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTableClick(tableNum)}
                  className="text-left w-full rounded-[4px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A1F] disabled:cursor-not-allowed"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-base font-bold text-[#2B1E16] tabular-nums">
                      {tableNum}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        occupied
                          ? 'bg-[#D98A1F] text-[#2B1E16]'
                          : 'bg-[#2E7D4F]/15 text-[#2E7D4F]'
                      }`}
                    >
                      {occupied ? 'Running' : 'Free'}
                    </span>
                  </div>

                  {occupied ? (
                    <div className="mt-2 space-y-0.5">
                      <div className="text-sm font-bold text-[#2B1E16] tabular-nums">
                        {formatCurrency(occupied.total_paise, UI_CURRENCY)}
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[11px] text-[#6E5A4B] tabular-nums">
                        <span>
                          {itemCount} {itemCount === 1 ? 'item' : 'items'}
                        </span>
                        {elapsed && (
                          <span className="inline-flex items-center gap-0.5 font-semibold text-[#6E5A4B]">
                            <Clock className="w-3 h-3" />
                            {elapsed}
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 text-xs font-medium text-[#2E7D4F]">
                      {moveSourceOrder ? 'Move here' : 'Available'}
                    </div>
                  )}
                </button>

                {occupied && !moveSourceOrder && (
                  <div className="mt-2.5 pt-2 border-t border-[#E3D7C5] flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleProformaClick(occupied)}
                      className="flex-1 flex items-center justify-center gap-1 rounded-[6px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 py-1 text-[11px] font-semibold text-[#2B1E16]"
                      title="Print Proforma Draft Bill"
                    >
                      <Printer className="w-3 h-3 text-[#6E5A4B]" /> Proforma
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setPendingProformaOrder(null);
                        setMoveSourceOrder(occupied);
                      }}
                      className="flex-1 flex items-center justify-center gap-1 rounded-[6px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 py-1 text-[11px] font-semibold text-[#2B1E16]"
                      title="Move or Merge Table"
                    >
                      <ArrowRightLeft className="w-3 h-3 text-[#6E5A4B]" /> Move
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {activeOpenOrder && activeOpenOrder.channel === 'DINE_IN' && !moveSourceOrder && (
          <div className="mt-4 pt-3 border-t border-[#E3D7C5] flex flex-wrap items-center justify-between gap-2 text-xs text-[#6E5A4B]">
            <span>
              Loaded tab:{' '}
              <strong className="text-[#2B1E16]">{activeOpenOrder.table_number}</strong>
              {activeOpenOrder.daily_token ? ` • Token #${activeOpenOrder.daily_token}` : ''}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleProformaClick(activeOpenOrder)}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/60 disabled:opacity-45 font-semibold text-[#2B1E16]"
              >
                Print Proforma Draft Bill
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPendingProformaOrder(null);
                  setMoveSourceOrder(activeOpenOrder);
                }}
                className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/60 disabled:opacity-45 font-semibold text-[#2B1E16]"
              >
                Move / Merge Current Tab
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
