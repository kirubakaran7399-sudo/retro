import { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, MessageSquare, Printer, RefreshCw, Search, X } from 'lucide-react';
import { formatCurrency, type OrderStatus } from '@retro/shared';
import type { OrderHistoryEntry, PrintJobOutcome } from '../../shared/posApi';
import { humanizePosError, parseStrict4DigitPinPaste } from '../utils/posUi';

interface OrdersHistoryProps {
  currencySymbol: string;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

type StatusFilterTab = 'ALL' | 'OPEN' | 'SETTLED' | 'VOIDED' | 'CANCELLED';

const STATUS_TABS: ReadonlyArray<{ id: StatusFilterTab; label: string; status?: OrderStatus }> = [
  { id: 'ALL', label: 'All', status: undefined },
  { id: 'OPEN', label: 'Running', status: 'OPEN' },
  { id: 'SETTLED', label: 'Settled', status: 'SETTLED' },
  { id: 'VOIDED', label: 'Voided', status: 'VOIDED' },
  { id: 'CANCELLED', label: 'Cancelled', status: 'CANCELLED' },
];

const ORDERS_PAGE_SIZE = 50;
const MAX_WA_RETRY_ATTEMPTS = 10;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface KotItemAddonEntry {
  name?: string;
  qtyPerItem?: number;
}

interface KotItemEntry {
  itemNameSnapshot?: string;
  qty?: number;
  cancelledQty?: number;
  notes?: string | null;
  addons?: KotItemAddonEntry[];
}

function parseKotItems(itemsJson: string): KotItemEntry[] {
  try {
    const parsed = JSON.parse(itemsJson);
    return Array.isArray(parsed) ? (parsed as KotItemEntry[]) : [];
  } catch {
    return [];
  }
}

function formatSignedRoundOff(paise: number, currency: string): string {
  if (paise > 0) return `+${formatCurrency(paise, currency)}`;
  return formatCurrency(paise, currency);
}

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
  currencySymbol,
  onPrintResults,
  onStatusMessage,
}: OrdersHistoryProps) {
  const currency = currencySymbol || '₹';
  const [orders, setOrders] = useState<OrderHistoryEntry[]>([]);
  const [totalMatchingOrders, setTotalMatchingOrders] = useState(0);
  const [query, setQuery] = useState('');
  const [businessDate, setBusinessDate] = useState('');
  const [statusTab, setStatusTab] = useState<StatusFilterTab>('ALL');
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [watchingWaOrderId, setWatchingWaOrderId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState<{ message: string; retryAction?: () => void } | null>(
    null,
  );
  const [page, setPage] = useState(0);
  const [showAll, setShowAll] = useState(false);

  const [printingKeys, setPrintingKeys] = useState<Set<string>>(() => new Set());
  const printingKeysRef = useRef<Set<string>>(new Set());
  const requestIdRef = useRef(0);
  const silentPollReqIdRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const detailCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const voidDialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pendingFocusRestoreRef = useRef(false);
  const [focusRestoreTick, setFocusRestoreTick] = useState(0);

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
  const safeTotal = Math.max(orders.length, totalMatchingOrders);
  const isTruncated = safeTotal > orders.length;

  const selectOrder = useCallback((nextId: number | null) => {
    setSelectedOrderId(nextId);
    setWatchingWaOrderId(null);
  }, []);

  const loadOrders = useCallback(
    async (overrideQuery?: string) => {
      const reqId = ++requestIdRef.current;
      setLoading(true);
      setErrorState(null);
      const activeQuery = (overrideQuery ?? queryRef.current).trim() || undefined;
      const trimmedDate = businessDate.trim() || undefined;
      try {
        const [list, total] = await Promise.all([
          window.posApi.listRecentOrders({
            businessDate: trimmedDate,
            query: activeQuery,
            status: activeStatus,
            limit: 500,
          }),
          typeof window.posApi.countRecentOrders === 'function'
            ? window.posApi.countRecentOrders({
                businessDate: trimmedDate,
                query: activeQuery,
                status: activeStatus,
              })
            : Promise.resolve<number | undefined>(undefined),
        ]);
        if (reqId !== requestIdRef.current) return;
        setOrders(list);
        setTotalMatchingOrders(typeof total === 'number' ? total : list.length);
      } catch (err) {
        if (reqId !== requestIdRef.current) return;
        setOrders([]);
        setTotalMatchingOrders(0);
        setErrorState({
          message: humanizePosError(err, 'Failed to load orders'),
          retryAction: () => void loadOrders(queryRef.current),
        });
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

  useEffect(() => {
    if (watchingWaOrderId === null || watchingWaOrderId !== selectedOrderId) {
      return;
    }
    let cancelled = false;
    let checks = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled || checks >= 6) {
        if (!cancelled && checks >= 6) {
          setWatchingWaOrderId(null);
        }
        return;
      }
      timerId = setTimeout(() => {
        void runTick();
      }, 2500);
    };

    const runTick = async () => {
      if (cancelled) return;
      checks += 1;
      const loadReqSnapshot = requestIdRef.current;
      const pollReqId = ++silentPollReqIdRef.current;
      try {
        const list = await window.posApi.listRecentOrders({
          businessDate: businessDate.trim() || undefined,
          query: queryRef.current.trim() || undefined,
          status: activeStatus,
          limit: 500,
        });
        if (cancelled || pollReqId !== silentPollReqIdRef.current) {
          return;
        }
        if (loadReqSnapshot !== requestIdRef.current) {
          scheduleNext();
          return;
        }
        setOrders(list);
        const updated = list.find((o) => o.id === watchingWaOrderId);
        const waStatus = updated?.whatsappOutbox?.status;
        if (!updated || (waStatus !== 'PENDING' && waStatus !== 'PROCESSING')) {
          setWatchingWaOrderId(null);
          return;
        }
      } catch {
        // Ignore transient poll errors so loading and errorState remain undisturbed.
      }
      scheduleNext();
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [watchingWaOrderId, selectedOrderId, businessDate, activeStatus]);

  function clearPendingSearchDebounce() {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }

  function handleQueryChange(next: string) {
    setQuery(next);
    queryRef.current = next;
    setPage(0);
    setWatchingWaOrderId(null);
    clearPendingSearchDebounce();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void loadOrders(next);
    }, 200);
  }

  function clearFilters() {
    clearPendingSearchDebounce();
    const alreadyDefaultServerFilters = businessDate === '' && statusTab === 'ALL';
    queryRef.current = '';
    setQuery('');
    setBusinessDate('');
    setStatusTab('ALL');
    setPage(0);
    setShowAll(false);
    setWatchingWaOrderId(null);
    if (alreadyDefaultServerFilters) {
      void loadOrders('');
    }
  }

  function handleRefresh() {
    clearPendingSearchDebounce();
    void loadOrders(queryRef.current);
  }

  function openVoidModal(order: OrderHistoryEntry) {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pendingFocusRestoreRef.current = false;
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
    pendingFocusRestoreRef.current = true;
    setVoidTarget(null);
    setVoidReason('');
    setVoidOwnerPin('');
    setVoidError(null);
    setRestoreStock(true);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally trigger focus restore when void modal closes
  useEffect(() => {
    if (voidTarget || !pendingFocusRestoreRef.current) return;
    pendingFocusRestoreRef.current = false;
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected) {
      prev.focus();
      return;
    }
    if (detailCloseBtnRef.current && detailCloseBtnRef.current.isConnected) {
      detailCloseBtnRef.current.focus();
      return;
    }
    rootRef.current?.focus();
  }, [voidTarget, focusRestoreTick]);

  useEffect(() => {
    if (!voidTarget && selectedOrderId === null) return;
    const hasExternalDialog = () =>
      Array.from(document.querySelectorAll('[role="dialog"]')).some(
        (el) => !rootRef.current?.contains(el),
      );
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasExternalDialog()) return;
      if (e.key === 'Tab' && voidTarget && voidDialogRef.current) {
        const focusables = Array.from(
          voidDialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.tabIndex !== -1 && !el.hasAttribute('disabled'));
        if (focusables.length === 0) {
          e.preventDefault();
          voidDialogRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !voidDialogRef.current.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && (active === first || active === voidDialogRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key !== 'Escape') return;
      if (voidTarget) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeVoidModal();
        return;
      }
      if (selectedOrderId !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        selectOrder(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [voidTarget, selectedOrderId, closeVoidModal, selectOrder]);

  async function runPrintJob(
    key: string,
    job: () => Promise<PrintJobOutcome[]>,
    successMessage: string,
    fallbackError: string,
  ) {
    if (printingKeysRef.current.has(key)) return;
    setErrorState(null);
    printingKeysRef.current.add(key);
    setPrintingKeys(new Set(printingKeysRef.current));
    try {
      const res = await job();
      onPrintResults(res);
      if (res.every((r) => r.ok)) {
        onStatusMessage(successMessage);
      }
    } catch (err) {
      setErrorState({
        message: humanizePosError(err, fallbackError),
        retryAction: () => void runPrintJob(key, job, successMessage, fallbackError),
      });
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

  async function handleRetryWhatsapp(outboxId: number, orderId: number) {
    const key = `wa-${outboxId}`;
    if (printingKeysRef.current.has(key)) return;
    setErrorState(null);
    printingKeysRef.current.add(key);
    setPrintingKeys(new Set(printingKeysRef.current));
    try {
      await window.posApi.retryWhatsappReceipt(outboxId);
      onStatusMessage('WhatsApp receipt queued for retry');
      setWatchingWaOrderId(orderId);
      await loadOrders(queryRef.current);
    } catch (err) {
      setErrorState({
        message: humanizePosError(err, 'Failed to retry WhatsApp receipt'),
        retryAction: () => void handleRetryWhatsapp(outboxId, orderId),
      });
    } finally {
      printingKeysRef.current.delete(key);
      setPrintingKeys(new Set(printingKeysRef.current));
    }
  }

  async function submitVoidOrder() {
    if (!voidTarget || voidSubmittingRef.current || voiding) return;
    if (!voidReason.trim()) {
      setVoidError('Void reason is required.');
      return;
    }
    const trimmedPin = voidOwnerPin.trim();
    if (!trimmedPin) {
      setVoidError('Owner PIN is required.');
      return;
    }
    if (trimmedPin.length !== 4) {
      setVoidError('Owner PIN must be 4 digits.');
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
        trimmedPin,
      );
      onPrintResults(res.printResults);
      onStatusMessage(`Voided with Credit Note ${res.creditNote.credit_note_number}`);
      voidSubmittingRef.current = false;
      setVoiding(false);
      setVoidTarget(null);
      setVoidReason('');
      setVoidOwnerPin('');
      setRestoreStock(true);
      try {
        await loadOrders(queryRef.current);
      } finally {
        pendingFocusRestoreRef.current = true;
        setFocusRestoreTick((t) => t + 1);
      }
    } catch (err) {
      setVoidError(humanizePosError(err, 'Void failed'));
      setVoidOwnerPin('');
      voidSubmittingRef.current = false;
      setVoiding(false);
    }
  }

  function handleVoidSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitVoidOrder();
  }

  const hasPanelActions = selectedOrder
    ? Boolean(
        selectedOrder.invoice_number ||
          selectedOrder.kots.length > 0 ||
          (selectedOrder.status === 'VOIDED' && selectedOrder.creditNote) ||
          selectedOrder.status === 'SETTLED',
      )
    : false;

  const renderVoidDigitButton = (digit: string) => (
    <button
      key={digit}
      type="button"
      disabled={voiding}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setVoidOwnerPin((prev) => (prev.length < 4 ? `${prev}${digit}` : prev));
        setVoidError(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void submitVoidOrder();
        }
      }}
      className="h-9 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:translate-y-[1px] text-sm font-semibold text-[#2B1E16] tabular-nums transition"
    >
      {digit}
    </button>
  );

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="flex-1 flex flex-col min-h-0 bg-[#FBF6EE] text-[#2B1E16] p-5 gap-4 overflow-hidden focus:outline-none"
    >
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
                clearPendingSearchDebounce();
                setBusinessDate(e.target.value);
                setPage(0);
                setWatchingWaOrderId(null);
              }}
              className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
            />
            {businessDate && (
              <button
                type="button"
                onClick={() => {
                  clearPendingSearchDebounce();
                  setBusinessDate('');
                  setPage(0);
                  setWatchingWaOrderId(null);
                }}
                className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] transition"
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
                    clearPendingSearchDebounce();
                    setStatusTab(tab.id);
                    setPage(0);
                    setWatchingWaOrderId(null);
                  }}
                  className={`px-3.5 py-1 rounded-full text-xs font-semibold transition ${
                    active
                      ? 'bg-[#D98A1F] text-[#2B1E16] shadow-sm'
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
              {safeTotal > ORDERS_PAGE_SIZE
                ? `Showing ${displayedOrders.length} of ${safeTotal} orders`
                : `${safeTotal} ${safeTotal === 1 ? 'order' : 'orders'}`}
              {isTruncated ? ' (latest 500 shown — refine search or date to see older)' : ''}
            </span>
            {!showAll && totalPages > 1 && (
              <>
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] disabled:opacity-40 text-[#2B1E16] transition"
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
                  className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] disabled:opacity-40 text-[#2B1E16] transition"
                >
                  Next
                </button>
              </>
            )}
            {orders.length > ORDERS_PAGE_SIZE && (
              <button
                type="button"
                onClick={() => setShowAll((prev) => !prev)}
                className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] active:translate-y-[1px] text-[#2B1E16] font-semibold transition"
              >
                {showAll ? 'Paginate (50/page)' : `Show All (${orders.length})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {errorState && (
        <div
          role="alert"
          className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs font-medium text-[#C62828] flex items-center justify-between gap-2"
        >
          <span className="min-w-0 break-words">{errorState.message}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {errorState.retryAction && (
              <button
                type="button"
                onClick={errorState.retryAction}
                className="px-2.5 py-1 rounded border border-[#C62828]/35 bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-[11px] font-semibold text-[#C62828] transition"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setErrorState(null)}
              className="p-1 rounded border border-[#C62828]/25 bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-[#C62828] transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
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
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => selectOrder(order.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectOrder(order.id);
                      }
                    }}
                    className={`cursor-pointer transition focus-visible:outline-2 focus-visible:outline-[#D98A1F] focus-visible:outline-offset-[-2px] ${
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
                      {formatCurrency(order.total_paise, currency)}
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

              {displayedOrders.length === 0 && (loading || !errorState) && (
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
                                  : statusTab === 'CANCELLED'
                                    ? 'No cancelled orders found.'
                                    : 'No orders recorded yet.'}
                        </span>
                        {hasActiveFilters && (
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="px-3 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] transition"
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
                ref={detailCloseBtnRef}
                type="button"
                aria-label="Close order details"
                onClick={() => selectOrder(null)}
                className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-1 text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16] transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Panel Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Customer & Timestamps */}
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-1.5">
                <div className="flex justify-between gap-3">
                  <span className="text-[#6E5A4B] shrink-0">Customer</span>
                  <span className="font-semibold text-[#2B1E16] text-right tabular-nums min-w-0 break-words">
                    {selectedOrder.customer
                      ? `${selectedOrder.customer.name ?? 'Guest'} (${selectedOrder.customer.phone_e164})`
                      : 'Walk-in Guest'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#6E5A4B]">Business Date</span>
                  <span className="font-medium text-[#2B1E16] tabular-nums">
                    {selectedOrder.business_date}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#6E5A4B]">Created</span>
                  <span className="text-[#2B1E16] tabular-nums">
                    {formatDateTime(selectedOrder.created_at)}
                  </span>
                </div>
                {selectedOrder.settled_at && (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#6E5A4B]">
                      {selectedOrder.status === 'VOIDED'
                        ? 'Voided / Closed'
                        : selectedOrder.status === 'CANCELLED'
                          ? 'Cancelled / Closed'
                          : 'Settled'}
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
                  <div className="flex items-center justify-between gap-2">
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
                    To: {selectedOrder.whatsappOutbox.phone_e164} • Attempts:{' '}
                    {selectedOrder.whatsappOutbox.retry_count}/{MAX_WA_RETRY_ATTEMPTS}
                  </div>
                  {selectedOrder.whatsappOutbox.status === 'PENDING' &&
                    selectedOrder.whatsappOutbox.next_retry_at && (
                      <div className="text-[#6E5A4B] tabular-nums">
                        Next retry: {formatDateTime(selectedOrder.whatsappOutbox.next_retry_at)}
                      </div>
                    )}
                  {selectedOrder.whatsappOutbox.status === 'SENT' &&
                    selectedOrder.whatsappOutbox.sent_at && (
                      <div className="text-[#2E7D4F] tabular-nums">
                        Sent: {formatDateTime(selectedOrder.whatsappOutbox.sent_at)}
                      </div>
                    )}
                  {selectedOrder.whatsappOutbox.last_error && (
                    <div className="text-[#C62828] font-medium break-words">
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
                        <div className="font-semibold text-[#2B1E16] min-w-0 break-words">
                          <span className="tabular-nums">{item.qty}×</span> {item.item_name_snapshot}
                        </div>
                        <div className="font-bold text-[#2B1E16] tabular-nums whitespace-nowrap">
                          {formatCurrency(item.line_total_paise, currency)}
                        </div>
                      </div>
                      {item.addons && item.addons.length > 0 && (
                        <div className="text-[11px] text-[#6E5A4B] pl-3">
                          {item.addons.map((addon) => (
                            <div key={addon.id} className="flex justify-between gap-2">
                              <span className="min-w-0 break-words">
                                + {addon.qty_per_item}× {addon.addon_name_snapshot}
                              </span>
                              <span className="tabular-nums shrink-0">
                                {formatCurrency(addon.price_paise * addon.qty_per_item, currency)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {item.notes && (
                        <div className="text-[11px] italic text-[#6E5A4B] pl-3 min-w-0 break-words">
                          Note: {item.notes}
                        </div>
                      )}
                      {item.discount_paise > 0 && (
                        <div className="text-[11px] text-[#2E7D4F] pl-3 flex justify-between">
                          <span>Line Discount</span>
                          <span className="tabular-nums">
                            -{formatCurrency(item.discount_paise, currency)}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* KOT History */}
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-2">
                  KOT History ({selectedOrder.kots.length})
                </h4>
                {selectedOrder.kots.length === 0 ? (
                  <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2.5 text-[#6E5A4B]">
                    No KOTs printed
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedOrder.kots.map((kot) => {
                      const kotItems = parseKotItems(kot.items_json);
                      const isCancel = kot.kot_type === 'CANCEL';
                      return (
                        <div
                          key={kot.id}
                          className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`font-bold tabular-nums ${
                                isCancel ? 'text-[#C62828]' : 'text-[#2B1E16]'
                              }`}
                            >
                              {isCancel
                                ? `CANCEL #${kot.kot_number_daily}`
                                : `KOT #${kot.kot_number_daily}`}
                            </span>
                            <span className="text-[11px] text-[#6E5A4B] tabular-nums">
                              {formatDateTime(kot.printed_at)}
                            </span>
                          </div>
                          {kotItems.length > 0 && (
                            <div className="space-y-1">
                              {kotItems.map((kItem, idx) => (
                                <div key={idx} className="space-y-0.5">
                                  <div className="font-medium text-[#2B1E16] min-w-0 break-words">
                                    <span className="tabular-nums">
                                      {isCancel
                                        ? `CANCEL ${kItem.cancelledQty ?? kItem.qty ?? 1}×`
                                        : `${kItem.qty ?? 1}×`}
                                    </span>{' '}
                                    {kItem.itemNameSnapshot ?? 'Item'}
                                  </div>
                                  {kItem.addons && kItem.addons.length > 0 && (
                                    <div className="pl-3 text-[11px] text-[#6E5A4B] space-y-0.5">
                                      {kItem.addons.map((addon, aIdx) => (
                                        <div key={aIdx} className="min-w-0 break-words">
                                          + {(addon.qtyPerItem ?? 1) > 1 ? `${addon.qtyPerItem}× ` : ''}
                                          {addon.name}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  {kItem.notes && (
                                    <div className="pl-3 text-[11px] italic text-[#6E5A4B] min-w-0 break-words">
                                      Note: {kItem.notes}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                          {isCancel && kot.cancel_reason && (
                            <div className="text-[11px] font-medium text-[#C62828] min-w-0 break-words">
                              Reason: {kot.cancel_reason}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Tax & Payment Breakdown */}
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-1.5">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-1">
                  Bill Summary
                </h4>
                <div className="flex justify-between text-[#2B1E16]">
                  <span>Subtotal</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.subtotal_paise, currency)}</span>
                </div>
                {selectedOrder.packaging_paise > 0 && (
                  <div className="flex justify-between text-[#6E5A4B]">
                    <span>Packaging</span>
                    <span className="tabular-nums">{formatCurrency(selectedOrder.packaging_paise, currency)}</span>
                  </div>
                )}
                {selectedOrder.discount_paise > 0 && (
                  <div className="flex justify-between text-[#2E7D4F]">
                    <span>Discount</span>
                    <span className="tabular-nums">-{formatCurrency(selectedOrder.discount_paise, currency)}</span>
                  </div>
                )}
                {selectedOrder.gst_liability !== 'AGGREGATOR_SEC_9_5' && (
                  <div className="flex justify-between text-[#6E5A4B]">
                    <span>Taxable Value</span>
                    <span className="tabular-nums">{formatCurrency(selectedOrder.taxable_paise, currency)}</span>
                  </div>
                )}
                {selectedOrder.gst_liability === 'AGGREGATOR_SEC_9_5' ? (
                  <div className="flex justify-between text-[#6E5A4B]">
                    <span>GST</span>
                    <span className="font-medium text-[#2B1E16]">Sec 9(5) 0% GST</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-[#6E5A4B]">
                      <span>CGST (2.5%)</span>
                      <span className="tabular-nums">{formatCurrency(selectedOrder.cgst_paise, currency)}</span>
                    </div>
                    <div className="flex justify-between text-[#6E5A4B]">
                      <span>SGST (2.5%)</span>
                      <span className="tabular-nums">{formatCurrency(selectedOrder.sgst_paise, currency)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between text-[#6E5A4B]">
                  <span>Round-Off</span>
                  <span className="tabular-nums">
                    {formatSignedRoundOff(selectedOrder.round_off_paise, currency)}
                  </span>
                </div>
                <div className="border-t border-[#E3D7C5] pt-1.5 flex justify-between text-sm font-bold text-[#2B1E16]">
                  <span>Total</span>
                  <span className="tabular-nums">{formatCurrency(selectedOrder.total_paise, currency)}</span>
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
                          <div className="flex justify-between gap-2">
                            <span className="min-w-0 break-words">
                              {p.method === 'AGGREGATOR_PAYOUT' ? 'Aggregator Payout' : p.method}
                              {p.reference ? ` (${p.reference})` : ''}
                            </span>
                            <span className="font-semibold tabular-nums shrink-0">
                              {formatCurrency(p.amount_paise, currency)}
                            </span>
                          </div>
                          {p.method === 'CASH' && p.cash_tendered_paise != null && (
                            <div className="flex justify-between text-[11px] text-[#6E5A4B] tabular-nums">
                              <span>Tendered {formatCurrency(p.cash_tendered_paise, currency)}</span>
                              <span>Change {formatCurrency(changePaise, currency)}</span>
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
                  <div className="text-[#2B1E16] min-w-0 break-words">
                    Reason: {selectedOrder.creditNote.reason}
                  </div>
                  <div className="text-[#6E5A4B] tabular-nums">
                    Amount: {formatCurrency(selectedOrder.creditNote.amount_paise, currency)} • Stock{' '}
                    {selectedOrder.creditNote.restore_stock ? 'restored' : 'not restored'}
                  </div>
                </div>
              )}
            </div>

            {/* Panel Actions */}
            {hasPanelActions && (
              <div className="p-3.5 border-t border-[#E3D7C5] bg-[#FBF6EE] flex flex-wrap gap-2 max-h-36 overflow-y-auto">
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

                {selectedOrder.status === 'SETTLED' &&
                  selectedOrder.whatsappOutbox?.status === 'FAILED' && (
                    <button
                      type="button"
                      disabled={printingKeys.has(`wa-${selectedOrder.whatsappOutbox.id}`)}
                      onClick={() =>
                        void handleRetryWhatsapp(
                          selectedOrder.whatsappOutbox!.id,
                          selectedOrder.id,
                        )
                      }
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
            )}
          </aside>
        )}
      </div>

      {/* Void Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 p-4 backdrop-blur-[1px]">
          <div
            ref={voidDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Void Order and Issue Credit Note"
            className="w-full max-w-md rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-[0_12px_32px_rgba(43,30,22,0.16)] max-h-[90vh] overflow-y-auto focus:outline-none"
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
                ? `Records sequential Credit Note (Aggregator Sec 9(5) — 0% restaurant GST) (${formatCurrency(voidTarget.total_paise, currency)}).`
                : `Issues sequential GST Credit Note (${formatCurrency(voidTarget.total_paise, currency)}).`}
            </p>
            <form onSubmit={handleVoidSubmit} className="space-y-3">
              <div>
                <label htmlFor="void-reason" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Void Reason
                </label>
                <input
                  id="void-reason"
                  type="text"
                  disabled={voiding}
                  value={voidReason}
                  onChange={(e) => {
                    setVoidReason(e.target.value);
                    setVoidError(null);
                  }}
                  placeholder="e.g. Wrong billing / Customer cancelled"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:bg-[#FFFFFF] focus:outline-none disabled:opacity-60"
                  autoFocus
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#2B1E16] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={voiding}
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
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4}
                  disabled={voiding}
                  value={voidOwnerPin}
                  onChange={(e) => {
                    setVoidOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    setVoidError(null);
                  }}
                  onPaste={(e) => {
                    e.preventDefault();
                    const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                    if (res.ok) {
                      setVoidOwnerPin(res.value);
                      setVoidError(null);
                    } else {
                      setVoidError(res.error);
                    }
                  }}
                  placeholder="Enter 4-digit Owner PIN"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:bg-[#FFFFFF] focus:outline-none disabled:opacity-60"
                />
                <div className="grid grid-cols-3 gap-1.5 mt-2" aria-label="Void PIN keypad">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(renderVoidDigitButton)}
                  <button
                    type="button"
                    disabled={voiding}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setVoidOwnerPin('');
                      setVoidError(null);
                    }}
                    className="h-9 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#6E5A4B] transition"
                  >
                    Clear
                  </button>
                  {renderVoidDigitButton('0')}
                  <button
                    type="button"
                    disabled={voiding}
                    aria-label="Backspace PIN"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setVoidOwnerPin((prev) => prev.slice(0, -1));
                      setVoidError(null);
                    }}
                    className="h-9 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#6E5A4B] transition"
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
