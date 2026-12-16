import { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, MessageSquare, Printer, RefreshCw, Search, X } from 'lucide-react';
import { formatCurrency, type OrderStatus } from '@retro/shared';
import type { OrderHistoryEntry, PrintJobOutcome } from '../../shared/posApi';
import { humanizePosError } from '../utils/posUi';

interface OrdersHistoryProps {
  currencySymbol: string;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

type StatusFilterTab = 'ALL' | 'OPEN' | 'SETTLED' | 'VOIDED';

const STATUS_TABS: ReadonlyArray<{ id: StatusFilterTab; label: string; status?: OrderStatus }> = [
  { id: 'ALL', label: 'All', status: undefined },
  { id: 'OPEN', label: 'Running', status: 'OPEN' },
  { id: 'SETTLED', label: 'Settled', status: 'SETTLED' },
  { id: 'VOIDED', label: 'Voided', status: 'VOIDED' },
];

const UI_CURRENCY = '₹';
const ORDERS_PAGE_SIZE = 50;

function formatTimeOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function formatOrderRef(order: OrderHistoryEntry): string {
  if (order.invoice_number) return order.invoice_number;
  if ((order.status === 'VOIDED' && !order.invoice_number) || order.status === 'CANCELLED') {
    return `CANCELLED #${order.id}`;
  }
  return `OPEN #${order.id}`;
}

function formatChannelName(channel: OrderHistoryEntry['channel']): string {
  if (channel === 'DINE_IN') return 'Dine-In';
  if (channel === 'TAKEAWAY') return 'Takeaway';
  if (channel === 'SWIGGY') return 'Swiggy';
  return 'Zomato';
}

function formatPaymentSummary(order: OrderHistoryEntry): string {
  const payments = order.payments ?? [];
  if (payments.length === 0) return '—';
  return payments
    .map((p) => (p.method === 'AGGREGATOR_PAYOUT' ? 'Aggregator' : p.method))
    .join(' + ');
}

function statusBadgeClass(status: OrderStatus): string {
  if (status === 'SETTLED') return 'bg-[#2E7D4F]/12 text-[#2E7D4F] border-[#2E7D4F]/30';
  if (status === 'VOIDED' || status === 'CANCELLED') {
    return 'bg-[#C62828]/12 text-[#C62828] border-[#C62828]/30';
  }
  return 'bg-[#D98A1F]/15 text-[#9A5B0B] border-[#D98A1F]/40';
}

function whatsappBadgeClass(status: string): string {
  if (status === 'SENT') return 'bg-[#2E7D4F]/12 text-[#2E7D4F] border-[#2E7D4F]/30';
  if (status === 'FAILED') return 'bg-[#C62828]/12 text-[#C62828] border-[#C62828]/30';
  return 'bg-[#F3EADA] text-[#6E5A4B] border-[#E3D7C5]';
}

export function OrdersHistory({
  currencySymbol: _currencySymbol,
  onPrintResults,
  onStatusMessage,
}: OrdersHistoryProps) {
  const [orders, setOrders] = useState<OrderHistoryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [statusTab, setStatusTab] = useState<StatusFilterTab>('ALL');
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [showAll, setShowAll] = useState(false);

  const [printingKeys, setPrintingKeys] = useState<Set<string>>(() => new Set());
  const printingKeysRef = useRef<Set<string>>(new Set());
  const requestIdRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');

  const [voidTarget, setVoidTarget] = useState<OrderHistoryEntry | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidOwnerPin, setVoidOwnerPin] = useState('');
  const [restoreStock, setRestoreStock] = useState(true);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const voidSubmittingRef = useRef(false);

  const activeStatus = STATUS_TABS.find((t) => t.id === statusTab)?.status;
  const selectedOrder = orders.find((o) => o.id === selectedOrderId) ?? null;
  const hasActiveFilters = Boolean(query.trim() || businessDate.trim() || statusTab !== 'ALL');
  const totalPages = Math.max(1, Math.ceil(orders.length / ORDERS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const displayedOrders = showAll
    ? orders
    : orders.slice(safePage * ORDERS_PAGE_SIZE, (safePage + 1) * ORDERS_PAGE_SIZE);

  const loadOrders = useCallback(
    async (overrideQuery?: string) => {
      const reqId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      const activeQuery = (overrideQuery ?? queryRef.current).trim() || undefined;
      try {
        const list = await window.posApi.listRecentOrders({
          businessDate: businessDate.trim() || undefined,
          query: activeQuery,
          status: activeStatus,
          limit: 500,
        });
        if (reqId !== requestIdRef.current) return;
        setOrders(list);
      } catch (err) {
        if (reqId !== requestIdRef.current) return;
        setError(humanizePosError(err, 'Failed to load orders'));
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [businessDate, activeStatus],
  );

  useEffect(() => {
    void loadOrders(queryRef.current);
  }, [loadOrders]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  function handleQueryChange(next: string) {
    setQuery(next);
    queryRef.current = next;
    setPage(0);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void loadOrders(next);
    }, 200);
  }

  function clearFilters() {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const alreadyDefaultServerFilters = businessDate === '' && statusTab === 'ALL';
    queryRef.current = '';
    setQuery('');
    setBusinessDate('');
    setStatusTab('ALL');
    setPage(0);
    if (alreadyDefaultServerFilters) {
      void loadOrders('');
    }
  }

  function handleRefresh() {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void loadOrders(query);
  }

  function openVoidModal(order: OrderHistoryEntry) {
    voidSubmittingRef.current = false;
    setVoiding(false);
    setVoidTarget(order);
    setVoidReason('');
    setVoidOwnerPin('');
    setVoidError(null);
    setRestoreStock(true);
  }

  const closeVoidModal = useCallback(() => {
    if (voidSubmittingRef.current) return;
    setVoidTarget(null);
    setVoidReason('');
    setVoidOwnerPin('');
    setVoidError(null);
    setRestoreStock(true);
  }, []);

  useEffect(() => {
    if (!voidTarget && selectedOrderId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (voidTarget) {
        e.preventDefault();
        closeVoidModal();
        return;
      }
      if (selectedOrderId !== null) {
        e.preventDefault();
        setSelectedOrderId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [voidTarget, selectedOrderId, closeVoidModal]);

  async function runPrintJob(
    key: string,
    job: () => Promise<PrintJobOutcome[]>,
    successMessage: string,
    fallbackError: string,
  ) {
    if (printingKeysRef.current.has(key)) return;
    setError(null);
    printingKeysRef.current.add(key);
    setPrintingKeys(new Set(printingKeysRef.current));
    try {
      const res = await job();
      onPrintResults(res);
      if (res.every((r) => r.ok)) {
        onStatusMessage(successMessage);
      }
    } catch (err) {
      setError(humanizePosError(err, fallbackError));
    } finally {
      printingKeysRef.current.delete(key);
      setPrintingKeys(new Set(printingKeysRef.current));
    }
  }

  function handleReprintBill(orderId: number) {
    return runPrintJob(
      `bill-${orderId}`,
      () => window.posApi.reprintBill(orderId),
      'Duplicate bill sent to printer',
      'Failed to reprint bill',
    );
  }

  function handleReprintKot(orderId: number, kotId: number) {
    return runPrintJob(
      `kot-${orderId}-${kotId}`,
      () => window.posApi.reprintKot(orderId, kotId),
      'Duplicate KOT sent to printer',
      'Failed to reprint KOT',
    );
  }

  function handleReprintCreditNote(orderId: number) {
    return runPrintJob(
      `cn-${orderId}`,
      () => window.posApi.reprintCreditNote(orderId),
      'Duplicate Credit Note sent to printer',
      'Failed to reprint Credit Note',
    );
  }

  async function handleRetryWhatsapp(outboxId: number) {
    const key = `wa-${outboxId}`;
    if (printingKeysRef.current.has(key)) return;
    setError(null);
    printingKeysRef.current.add(key);
    setPrintingKeys(new Set(printingKeysRef.current));
    try {
      await window.posApi.retryWhatsappReceipt(outboxId);
      onStatusMessage('WhatsApp receipt queued for retry');
      await loadOrders(query);
    } catch (err) {
      setError(humanizePosError(err, 'Failed to retry WhatsApp receipt'));
    } finally {
      printingKeysRef.current.delete(key);
      setPrintingKeys(new Set(printingKeysRef.current));
    }
  }

  async function handleVoidSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!voidTarget || voidSubmittingRef.current || voiding) return;
    if (!voidReason.trim()) {
      setVoidError('Void reason is required.');
      return;
    }
    if (!voidOwnerPin.trim()) {
      setVoidError('Owner PIN is required.');
      return;
    }
    voidSubmittingRef.current = true;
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
      voidSubmittingRef.current = false;
      setVoiding(false);
      setVoidTarget(null);
      setVoidReason('');
      setVoidOwnerPin('');
      setRestoreStock(true);
      await loadOrders(query);
    } catch (err) {
      setVoidError(humanizePosError(err, 'Void failed'));
      voidSubmittingRef.current = false;
      setVoiding(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FBF6EE] text-[#2B1E16] p-5 gap-4 overflow-hidden">
      {/* Header & Filter Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#2B1E16]">Orders & Reprints</h2>
            <p className="text-xs text-[#6E5A4B]">
              Click any order to inspect items, tax breakdown, reprints, WhatsApp delivery, or void with Credit Note.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-4 h-4 text-[#6E5A4B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search orders"
                value={query}
                onChange={(e) => handleQueryChange(e.target.value)}
                placeholder="Invoice #, Token #, Pickup Code, Phone..."
                className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] pl-9 pr-3 py-2 text-sm text-[#2B1E16] w-72 focus:border-[#D98A1F] focus:outline-none"
              />
            </div>

            <input
              type="date"
              aria-label="Filter by business date"
              value={businessDate}
              onChange={(e) => {
                setBusinessDate(e.target.value);
                setPage(0);
              }}
              className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
            />
            {businessDate && (
              <button
                type="button"
                onClick={() => {
                  setBusinessDate('');
                  setPage(0);
                }}
                className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16] transition"
              >
                Clear Date
              </button>
            )}

            <button
              type="button"
              onClick={handleRefresh}
              className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] flex items-center gap-1.5 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Status Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="Order status filter" className="inline-flex rounded-full border border-[#E3D7C5] bg-[#FFFFFF] p-1 gap-1">
            {STATUS_TABS.map((tab) => {
              const active = statusTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setStatusTab(tab.id);
                    setPage(0);
                  }}
                  className={`px-3.5 py-1 rounded-full text-xs font-semibold transition ${
                    active
                      ? 'bg-[#D98A1F] text-[#FFFFFF] shadow-sm'
                      : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-[#6E5A4B] tabular-nums">
            <span>
              {orders.length > ORDERS_PAGE_SIZE
                ? `Showing ${displayedOrders.length} of ${orders.length}${orders.length === 500 ? '+' : ''} orders`
                : `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`}
              {orders.length === 500 ? ' (latest 500 shown — refine search or date to see older)' : ''}
            </span>
            {!showAll && totalPages > 1 && (
              <>
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-40 text-[#2B1E16]"
                >
                  Prev
                </button>
                <span>
                  Page {safePage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-40 text-[#2B1E16]"
                >
                  Next
                </button>
              </>
            )}
            {orders.length > ORDERS_PAGE_SIZE && (
              <button
                type="button"
                onClick={() => setShowAll((prev) => !prev)}
                className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold"
              >
                {showAll ? 'Paginate (50/page)' : `Show All (${orders.length})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs font-medium text-[#C62828] flex items-center justify-between gap-2"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadOrders(queryRef.current)}
            className="px-2.5 py-1 rounded border border-[#C62828]/35 bg-[#FFFFFF] hover:bg-[#F3EADA] text-[11px] font-semibold text-[#C62828] shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Content: Table + Optional Right Slide-Over */}
      <div className="flex-1 min-h-0 flex gap-4 overflow-hidden">
        <div className="flex-1 min-w-0 overflow-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-[#F3EADA] border-b border-[#E3D7C5] text-[#6E5A4B] uppercase tracking-wide">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold">Time</th>
                <th scope="col" className="px-4 py-3 font-semibold">Token / Invoice #</th>
                <th scope="col" className="px-4 py-3 font-semibold">Channel / Table</th>
                <th scope="col" className="px-4 py-3 font-semibold text-right">Items</th>
                <th scope="col" className="px-4 py-3 font-semibold text-right">Total</th>
                <th scope="col" className="px-4 py-3 font-semibold">Payment Mode</th>
                <th scope="col" className="px-4 py-3 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3D7C5]">
              {displayedOrders.map((order) => {
                const isSelected = order.id === selectedOrder?.id;
                const itemCount = order.items.reduce((sum, item) => sum + item.qty, 0);
                return (
                  <tr
                    key={order.id}
                    tabIndex={0}
                    onClick={() => setSelectedOrderId(order.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedOrderId(order.id);
                      }
                    }}
                    className={`cursor-pointer transition ${
                      isSelected
                        ? 'bg-[#D98A1F]/12'
                        : 'hover:bg-[#F3EADA]/65'
                    }`}
                  >
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-semibold text-[#2B1E16] tabular-nums">
                        {formatTimeOnly(order.settled_at ?? order.created_at)}
                      </div>
                      <div className="text-[11px] text-[#6E5A4B] tabular-nums">
                        {order.business_date}
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="font-bold text-[#2B1E16] tabular-nums">
                        {formatOrderRef(order)}
                      </div>
                      <div className="text-[11px] text-[#6E5A4B] tabular-nums">
                        {order.daily_token != null ? `Token #${order.daily_token}` : `Order #${order.id}`}
                        {order.creditNote ? ` • CN: ${order.creditNote.credit_note_number}` : ''}
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="font-medium text-[#2B1E16]">
                        {formatChannelName(order.channel)}
                        {order.table_number ? ` • ${order.table_number}` : ''}
                        {order.external_aggregator_id ? ` • #${order.external_aggregator_id}` : ''}
                      </div>
                      {order.customer && (
                        <div className="text-[11px] text-[#6E5A4B] tabular-nums">
                          {order.customer.name ? `${order.customer.name} · ` : ''}
                          {order.customer.phone_e164}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 text-right font-semibold text-[#2B1E16] tabular-nums">
                      {itemCount}
                    </td>

                    <td className="px-4 py-3 text-right font-bold text-[#2B1E16] tabular-nums">
                      {formatCurrency(order.total_paise, UI_CURRENCY)}
                    </td>

                    <td className="px-4 py-3 text-[#6E5A4B] font-medium">
                      {formatPaymentSummary(order)}
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${statusBadgeClass(order.status)}`}
                        >
                          {order.status === 'OPEN' ? 'RUNNING' : order.status}
                        </span>
                        {order.whatsappOutbox && (
                          <span
                            title={order.whatsappOutbox.last_error ?? undefined}
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${whatsappBadgeClass(order.whatsappOutbox.status)}`}
                          >
                            WA: {order.whatsappOutbox.status}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {displayedOrders.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-sm text-[#6E5A4B]">
                    {loading ? (
                      'Loading orders...'
                    ) : (
                      <div className="flex flex-col items-center gap-2.5">
                        <span>
                          {query.trim() || businessDate.trim()
                            ? 'No orders match your search or date filter.'
                            : statusTab === 'OPEN'
                              ? 'No running orders right now.'
                              : statusTab === 'SETTLED'
                                ? 'No settled orders found.'
                                : statusTab === 'VOIDED'
                                  ? 'No voided orders found.'
                                  : 'No orders recorded yet.'}
                        </span>
                        {hasActiveFilters && (
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="px-3 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16] transition"
                          >
                            Clear filters
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Right Slide-Over Detail Panel */}
        {selectedOrder && (
          <aside
            aria-label="Order Details"
            className="w-[410px] shrink-0 rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] shadow-[0_6px_24px_rgba(43,30,22,0.12)] flex flex-col min-h-0 overflow-hidden"
          >
            {/* Panel Header */}
            <div className="px-4 py-3.5 border-b border-[#E3D7C5] bg-[#FBF6EE] flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-[#2B1E16] tabular-nums">
                    {formatOrderRef(selectedOrder)}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${statusBadgeClass(selectedOrder.status)}`}
                  >
                    {selectedOrder.status === 'OPEN' ? 'RUNNING' : selectedOrder.status}
                  </span>
                </div>
                <p className="text-xs text-[#6E5A4B] mt-0.5 tabular-nums">
                  {formatChannelName(selectedOrder.channel)}
                  {selectedOrder.table_number ? ` • ${selectedOrder.table_number}` : ''}
                  {selectedOrder.external_aggregator_id ? ` • Pickup ${selectedOrder.external_aggregator_id}` : ''}
                  {selectedOrder.daily_token != null ? ` • Token #${selectedOrder.daily_token}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close order details"
                onClick={() => setSelectedOrderId(null)}
                className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-1 text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16] transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Panel Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Customer & Timestamps */}
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#6E5A4B]">Customer</span>
                  <span className="font-semibold text-[#2B1E16] text-right tabular-nums">
                    {selectedOrder.customer
                      ? `${selectedOrder.customer.name ?? 'Guest'} (${selectedOrder.customer.phone_e164})`
                      : 'Walk-in Guest'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6E5A4B]">Business Date</span>
                  <span className="font-medium text-[#2B1E16] tabular-nums">
                    {selectedOrder.business_date}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6E5A4B]">Created</span>
                  <span className="text-[#2B1E16] tabular-nums">
                    {formatDateTime(selectedOrder.created_at)}
                  </span>
                </div>
                {selectedOrder.settled_at && (
                  <div className="flex justify-between">
                    <span className="text-[#6E5A4B]">
                      {selectedOrder.status === 'VOIDED' ? 'Voided / Closed' : 'Settled'}
                    </span>
                    <span className="text-[#2B1E16] tabular-nums">
                      {formatDateTime(selectedOrder.settled_at)}
                    </span>
                  </div>
                )}
              </div>

              {/* WhatsApp Outbox Status */}
              {selectedOrder.whatsappOutbox && (
                <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#2B1E16] flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-[#6E5A4B]" />
                      WhatsApp Receipt
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${whatsappBadgeClass(selectedOrder.whatsappOutbox.status)}`}
                    >
                      WA: {selectedOrder.whatsappOutbox.status}
                    </span>
                  </div>
                  <div className="text-[#6E5A4B] tabular-nums">
                    To: {selectedOrder.whatsappOutbox.phone_e164}
                  </div>
                  {selectedOrder.whatsappOutbox.last_error && (
                    <div className="text-[#C62828] font-medium">
                      Error: {selectedOrder.whatsappOutbox.last_error}
                    </div>
                  )}
                </div>
              )}

              {/* Line Items */}
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-2">
                  Items ({selectedOrder.items.length})
                </h4>
                <div className="divide-y divide-[#E3D7C5] rounded-lg border border-[#E3D7C5] bg-[#FFFFFF]">
                  {selectedOrder.items.map((item) => (
                    <div key={item.id} className="p-2.5 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-[#2B1E16]">
                          <span className="tabular-nums">{item.qty}×</span> {item.item_name_snapshot}
                        </div>
                        <div className="font-bold text-[#2B1E16] tabular-nums whitespace-nowrap">
                          {formatCurrency(item.line_total_paise, UI_CURRENCY)}
                        </div>
                      </div>
                      {item.addons && item.addons.length > 0 && (
                        <div className="text-[11px] text-[#6E5A4B] pl-3">
                          {item.addons.map((addon) => (
                            <div key={addon.id} className="flex justify-between">
                              <span>
                                + {addon.qty_per_item}× {addon.addon_name_snapshot}
                              </span>
                              <span className="tabular-nums">
                                {formatCurrency(addon.price_paise * addon.qty_per_item, UI_CURRENCY)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {item.notes && (
                        <div className="text-[11px] italic text-[#6E5A4B] pl-3">
                          Note: {item.notes}
                        </div>
                      )}
                      {item.discount_paise > 0 && (
                        <div className="text-[11px] text-[#2E7D4F] pl-3 flex justify-between">
                          <span>Line Discount</span>
                          <span className="tabular-nums">
                            -{formatCurrency(item.discount_paise, UI_CURRENCY)}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Tax & Payment Breakdown */}
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-1.5">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-1">
                  Bill Summary
                </h4>
                <div className="flex justify-between text-[#2B1E16]">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.subtotal_paise, UI_CURRENCY)}</span>
                </div>
                {selectedOrder.packaging_paise > 0 && (
                  <div className="flex justify-between text-[#6E5A4B]">
                    <span>Packaging</span>
                    <span className="tabular-nums">{formatCurrency(selectedOrder.packaging_paise, UI_CURRENCY)}</span>
                  </div>
                )}
                {selectedOrder.discount_paise > 0 && (
                  <div className="flex justify-between text-[#2E7D4F]">
                    <span>Discount</span>
                    <span className="tabular-nums">-{formatCurrency(selectedOrder.discount_paise, UI_CURRENCY)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[#6E5A4B]">
                  <span>Taxable Value</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.taxable_paise, UI_CURRENCY)}</span>
                </div>
                {selectedOrder.gst_liability === 'AGGREGATOR_SEC_9_5' ? (
                  <div className="flex justify-between text-[#6E5A4B]">
                    <span>GST</span>
                    <span className="font-medium text-[#2B1E16]">Sec 9(5) 0% GST</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-[#6E5A4B]">
                      <span>CGST (2.5%)</span>
                      <span className="tabular-nums">{formatCurrency(selectedOrder.cgst_paise, UI_CURRENCY)}</span>
                    </div>
                    <div className="flex justify-between text-[#6E5A4B]">
                      <span>SGST (2.5%)</span>
                      <span className="tabular-nums">{formatCurrency(selectedOrder.sgst_paise, UI_CURRENCY)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between text-[#6E5A4B]">
                  <span>Round-Off</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.round_off_paise, UI_CURRENCY)}</span>
                </div>
                <div className="border-t border-[#E3D7C5] pt-1.5 flex justify-between text-sm font-bold text-[#2B1E16]">
                  <span>Total</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.total_paise, UI_CURRENCY)}</span>
                </div>

                {(selectedOrder.payments ?? []).length > 0 && (
                  <div className="border-t border-[#E3D7C5] pt-2 mt-2 space-y-1">
                    <div className="text-[11px] font-semibold text-[#6E5A4B]">Payments</div>
                    {(selectedOrder.payments ?? []).map((p) => {
                      const changePaise =
                        p.method === 'CASH' && p.cash_tendered_paise != null
                          ? Math.max(0, p.cash_tendered_paise - p.amount_paise)
                          : 0;
                      return (
                        <div key={p.id} className="space-y-0.5 text-[#2B1E16]">
                          <div className="flex justify-between">
                            <span>
                              {p.method === 'AGGREGATOR_PAYOUT' ? 'Aggregator Payout' : p.method}
                              {p.reference ? ` (${p.reference})` : ''}
                            </span>
                            <span className="font-semibold tabular-nums">
                              {formatCurrency(p.amount_paise, UI_CURRENCY)}
                            </span>
                          </div>
                          {p.method === 'CASH' && p.cash_tendered_paise != null && (
                            <div className="flex justify-between text-[11px] text-[#6E5A4B] tabular-nums">
                              <span>Tendered {formatCurrency(p.cash_tendered_paise, UI_CURRENCY)}</span>
                              <span>Change {formatCurrency(changePaise, UI_CURRENCY)}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {selectedOrder.creditNote && (
                <div className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/8 p-3 space-y-1">
                  <div className="font-bold text-[#C62828]">
                    Credit Note: {selectedOrder.creditNote.credit_note_number}
                  </div>
                  <div className="text-[#2B1E16]">Reason: {selectedOrder.creditNote.reason}</div>
                  <div className="text-[#6E5A4B] tabular-nums">
                    Amount: {formatCurrency(selectedOrder.creditNote.amount_paise, UI_CURRENCY)} • Stock{' '}
                    {selectedOrder.creditNote.restore_stock ? 'restored' : 'not restored'}
                  </div>
                </div>
              )}
            </div>

            {/* Panel Actions */}
            <div className="p-3.5 border-t border-[#E3D7C5] bg-[#FBF6EE] flex flex-wrap gap-2">
              {Boolean(selectedOrder.invoice_number) && (
                <button
                  type="button"
                  disabled={printingKeys.has(`bill-${selectedOrder.id}`)}
                  onClick={() => void handleReprintBill(selectedOrder.id)}
                  className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] disabled:opacity-50 text-xs font-semibold text-[#2B1E16] flex items-center gap-1.5 transition"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Reprint (DUPLICATE)
                </button>
              )}

              {selectedOrder.kots.map((kot) => {
                const kotKey = `kot-${selectedOrder.id}-${kot.id}`;
                const kotLabel =
                  kot.kot_type === 'CANCEL'
                    ? `CANCEL #${kot.kot_number_daily}`
                    : `KOT #${kot.kot_number_daily}`;
                return (
                  <button
                    key={kot.id}
                    type="button"
                    disabled={printingKeys.has(kotKey)}
                    onClick={() => void handleReprintKot(selectedOrder.id, kot.id)}
                    className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] disabled:opacity-50 text-xs font-semibold text-[#2B1E16] flex items-center gap-1.5 transition"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    {kotLabel}
                  </button>
                );
              })}

              {selectedOrder.status === 'VOIDED' && selectedOrder.creditNote && (
                <button
                  type="button"
                  disabled={printingKeys.has(`cn-${selectedOrder.id}`)}
                  onClick={() => void handleReprintCreditNote(selectedOrder.id)}
                  className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] disabled:opacity-50 text-xs font-semibold text-[#2B1E16] flex items-center gap-1.5 transition"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Reprint Credit Note
                </button>
              )}

              {selectedOrder.whatsappOutbox?.status === 'FAILED' && (
                <button
                  type="button"
                  disabled={printingKeys.has(`wa-${selectedOrder.whatsappOutbox.id}`)}
                  onClick={() => void handleRetryWhatsapp(selectedOrder.whatsappOutbox!.id)}
                  className="px-3 py-2 rounded-lg border border-[#D98A1F] bg-[#D98A1F]/12 hover:bg-[#D98A1F]/20 active:translate-y-[1px] disabled:opacity-50 text-xs font-semibold text-[#2B1E16] flex items-center gap-1.5 transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry WA
                </button>
              )}

              {selectedOrder.status === 'SETTLED' && (
                <button
                  type="button"
                  onClick={() => openVoidModal(selectedOrder)}
                  className="ml-auto px-3 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] active:translate-y-[1px] text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5 transition"
                >
                  <Ban className="w-3.5 h-3.5" />
                  Void (Credit Note)
                </button>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Void Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 p-4 backdrop-blur-[1px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Void Order and Issue Credit Note"
            className="w-full max-w-md rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-[0_12px_32px_rgba(43,30,22,0.16)] max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-2 mb-1">
              <h3 className="text-base font-bold text-[#2B1E16]">
                Void Invoice {voidTarget.invoice_number}
              </h3>
              <button
                type="button"
                aria-label="Close void modal"
                disabled={voiding}
                onClick={closeVoidModal}
                className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-1 text-[#6E5A4B] hover:bg-[#F3EADA] disabled:opacity-40 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#6E5A4B] mb-4 tabular-nums">
              {voidTarget.gst_liability === 'AGGREGATOR_SEC_9_5'
                ? `Records sequential Credit Note (Aggregator Sec 9(5) — 0% restaurant GST) (${formatCurrency(voidTarget.total_paise, UI_CURRENCY)}).`
                : `Issues sequential GST Credit Note (${formatCurrency(voidTarget.total_paise, UI_CURRENCY)}).`}
            </p>
            <form onSubmit={(e) => void handleVoidSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="void-reason" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Void Reason
                </label>
                <input
                  id="void-reason"
                  type="text"
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Wrong billing / Customer cancelled"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:bg-[#FFFFFF] focus:outline-none"
                  autoFocus
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#2B1E16] cursor-pointer">
                <input
                  type="checkbox"
                  checked={restoreStock}
                  onChange={(e) => setRestoreStock(e.target.checked)}
                  className="accent-[#D98A1F]"
                />
                Restore stock to inventory?
              </label>

              <div>
                <label htmlFor="void-owner-pin" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Owner PIN
                </label>
                <input
                  id="void-owner-pin"
                  type="password"
                  inputMode="numeric"
                  value={voidOwnerPin}
                  onChange={(e) => setVoidOwnerPin(e.target.value)}
                  placeholder="Enter Owner PIN"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:bg-[#FFFFFF] focus:outline-none"
                />
                <div className="grid grid-cols-3 gap-1.5 mt-2" aria-label="Void PIN keypad">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                    <button
                      key={d}
                      type="button"
                      disabled={voiding}
                      onClick={() => setVoidOwnerPin((prev) => (prev.length < 8 ? `${prev}${d}` : prev))}
                      className="h-9 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-sm font-semibold text-[#2B1E16] tabular-nums"
                    >
                      {d}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={voiding}
                    onClick={() => setVoidOwnerPin('')}
                    className="h-9 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] text-xs font-semibold text-[#6E5A4B]"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    disabled={voiding}
                    onClick={() => setVoidOwnerPin((prev) => (prev.length < 8 ? `${prev}0` : prev))}
                    className="h-9 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-sm font-semibold text-[#2B1E16] tabular-nums"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    disabled={voiding}
                    aria-label="Backspace PIN"
                    onClick={() => setVoidOwnerPin((prev) => prev.slice(0, -1))}
                    className="h-9 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] text-xs font-semibold text-[#6E5A4B]"
                  >
                    ⌫
                  </button>
                </div>
              </div>

              {voidError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs font-medium text-[#C62828]"
                >
                  {voidError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={voiding}
                  onClick={closeVoidModal}
                  className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16] disabled:opacity-40 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={voiding}
                  className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] active:translate-y-[1px] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] transition"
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
