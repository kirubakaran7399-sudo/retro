import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Grid3X3,
  PauseCircle,
  Plus,
  Printer,
  Search,
  Split,
  Trash2,
  X,
} from 'lucide-react';
import {
  calculateOrderTotals,
  formatCurrency,
  type Channel,
  type GstLiability,
  type OrderWithItems,
  type RestaurantSettings,
  type StaffSession,
} from '@retro/shared';
import type {
  CatalogData,
  MenuItemWithDetails,
  OrderItemInputDto,
  PrintJobOutcome,
} from '../../shared/posApi';
import {
  QUICK_KITCHEN_NOTES,
  buildCartLineSignature,
  computeLineUnitTotalPaise,
  getChannelPricePaise,
  type CartAddonSelection,
  type CartLine,
} from '../types';
import { CheckoutModal, type CheckoutConfirmPayload } from './CheckoutModal';
import { OwnerPinModal } from './OwnerPinModal';
import { TableGridModal } from './TableGridModal';
import { VariantAddonModal } from './VariantAddonModal';

interface PosBillingProps {
  session: StaffSession;
  catalog: CatalogData;
  settings: RestaurantSettings;
  openOrders: OrderWithItems[];
  externalModalOpen?: boolean;
  isActiveTab?: boolean;
  onRefreshOpenOrders: () => Promise<void>;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

const CHANNEL_CONFIG: Array<{
  channel: Channel;
  label: string;
  shortcut: string;
}> = [
  { channel: 'DINE_IN', label: 'Dine-In', shortcut: 'F2' },
  { channel: 'TAKEAWAY', label: 'Takeaway', shortcut: 'F3' },
  { channel: 'SWIGGY', label: 'Swiggy', shortcut: 'F4' },
  { channel: 'ZOMATO', label: 'Zomato', shortcut: 'F5' },
];

function createLocalId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function hydrateCartFromOrder(order: OrderWithItems): CartLine[] {
  return order.items.map((item) => ({
    localId: `oi-${item.id}`,
    orderItemId: item.id,
    kotPrintedQty: item.kot_printed_qty,
    menuItemId: item.menu_item_id,
    variantId: item.variant_id,
    itemName: item.item_name_snapshot,
    qty: item.qty,
    baseUnitPricePaise: item.base_unit_price_paise,
    addons: (item.addons ?? []).map((a) => ({
      addonId: a.addon_id,
      name: a.addon_name_snapshot,
      pricePaise: a.price_paise,
      qtyPerItem: a.qty_per_item,
    })),
    notes: item.notes,
  }));
}

function isItemSellable(item: MenuItemWithDetails): boolean {
  return item.is_available && (!item.has_variants || item.variants.some((v) => v.is_active));
}

function buildAddonSignature(addons: Array<{ addonId: number; qtyPerItem: number }>): string {
  return addons
    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
    .sort()
    .join(',');
}

function hasUnsavedOrderEdits(cart: CartLine[], activeOpenOrder: OrderWithItems | null): boolean {
  if (!activeOpenOrder) {
    return cart.length > 0;
  }
  if (cart.some((l) => !l.orderItemId)) {
    return true;
  }
  if (cart.length !== activeOpenOrder.items.length) {
    return true;
  }
  const serverById = new Map(activeOpenOrder.items.map((item) => [item.id, item]));
  for (const line of cart) {
    const serverItem = line.orderItemId ? serverById.get(line.orderItemId) : undefined;
    if (!serverItem) return true;
    if (line.qty !== serverItem.qty) return true;
    if (line.variantId !== serverItem.variant_id) return true;
    if ((line.notes ?? '').trim() !== (serverItem.notes ?? '').trim()) return true;
    const serverAddonSig = buildAddonSignature(
      (serverItem.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
    );
    if (buildAddonSignature(line.addons) !== serverAddonSig) return true;
  }
  return false;
}

function repriceCartLines(
  lines: CartLine[],
  nextChannel: Channel,
  itemById: Map<number, MenuItemWithDetails>,
): CartLine[] {
  return lines.map((line) => {
    const item = itemById.get(line.menuItemId);
    if (!item) return line;
    const variant =
      line.variantId !== null
        ? item.variants.find((v) => v.id === line.variantId) ?? null
        : null;
    const nextPrice = variant
      ? getChannelPricePaise(variant, nextChannel)
      : getChannelPricePaise(item, nextChannel);
    return { ...line, baseUnitPricePaise: nextPrice };
  });
}

export function PosBilling({
  session,
  catalog,
  settings,
  openOrders,
  externalModalOpen = false,
  isActiveTab = true,
  onRefreshOpenOrders,
  onPrintResults,
  onStatusMessage,
}: PosBillingProps) {
  const [channel, setChannel] = useState<Channel>('DINE_IN');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [activeOpenOrder, setActiveOpenOrder] = useState<OrderWithItems | null>(null);

  const [riderCode, setRiderCode] = useState('');
  const [aggregatorPackagingRupees, setAggregatorPackagingRupees] = useState('0');

  const [variantModalState, setVariantModalState] = useState<{
    item: MenuItemWithDetails;
    editingLocalId?: string;
    initialVariantId?: number | null;
    initialAddons?: CartAddonSelection[];
    initialNotes?: string | null;
    initialQty?: number;
    kotPrintedQty?: number;
  } | null>(null);

  const [splitTargetLine, setSplitTargetLine] = useState<CartLine | null>(null);
  const [splitNoteDraft, setSplitNoteDraft] = useState('');
  const [showTableModal, setShowTableModal] = useState(false);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);

  const [cancelKotTarget, setCancelKotTarget] = useState<{
    line: CartLine;
    newQty: number;
  } | null>(null);

  const [holdingOrder, setHoldingOrder] = useState(false);
  const holdingRef = useRef(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const anyModalOpen = Boolean(
    externalModalOpen ||
      cancelKotTarget ||
      showCheckoutModal ||
      splitTargetLine ||
      variantModalState ||
      showTableModal,
  );

  const takeawayHeldCount = useMemo(
    () => openOrders.filter((o) => o.channel === 'TAKEAWAY').length,
    [openOrders],
  );

  const itemById = useMemo(
    () => new Map(catalog.items.map((item) => [item.id, item])),
    [catalog.items],
  );

  const currencySymbol = settings.currency_symbol || 'Rs.';
  const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
  const gstLiability: GstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.items.filter((item) => {
      if (q) {
        const matchesName = item.name.toLowerCase().includes(q);
        const matchesCode = (item.short_code ?? '').toLowerCase().includes(q);
        return matchesName || matchesCode;
      }
      if (selectedCategoryId !== 'ALL' && item.category_id !== selectedCategoryId) {
        return false;
      }
      return true;
    });
  }, [catalog.items, searchQuery, selectedCategoryId]);

  const subtotalPaise = useMemo(
    () => cart.reduce((sum, line) => sum + computeLineUnitTotalPaise(line) * line.qty, 0),
    [cart],
  );

  const packagingPaise = useMemo(() => {
    if (isAggregator) {
      const n = Number(aggregatorPackagingRupees);
      return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
    }
    return activeOpenOrder?.packaging_paise ?? 0;
  }, [isAggregator, aggregatorPackagingRupees, activeOpenOrder]);

  const discountPaise = activeOpenOrder?.discount_paise ?? 0;

  const totals = useMemo(
    () =>
      calculateOrderTotals({
        subtotalPaise,
        packagingPaise,
        discountPaise,
        gstLiability,
      }),
    [subtotalPaise, packagingPaise, discountPaise, gstLiability],
  );

  function openCheckoutModal() {
    if (cart.length === 0 || holdingRef.current || holdingOrder) return;
    searchInputRef.current?.blur();
    setCheckoutSubmitting(false);
    setShowCheckoutModal(true);
  }

  function openTableModal() {
    searchInputRef.current?.blur();
    setShowTableModal(true);
  }

  function switchChannel(nextChannel: Channel) {
    if (nextChannel === channel) return;
    setErrorBanner(null);

    if (activeOpenOrder && activeOpenOrder.channel !== nextChannel) {
      if (hasUnsavedOrderEdits(cart, activeOpenOrder)) {
        if (!window.confirm('Discard unsaved cart items/changes and switch channel?')) {
          return;
        }
      }
      setActiveOpenOrder(null);
      setSelectedTable(null);
      setCart([]);
    } else {
      if (nextChannel !== 'DINE_IN') {
        setSelectedTable(null);
      }
      setCart((prev) => repriceCartLines(prev, nextChannel, itemById));
    }

    setRiderCode('');
    setAggregatorPackagingRupees('0');
    setChannel(nextChannel);
  }

  useEffect(() => {
    if (anyModalOpen) {
      searchInputRef.current?.blur();
    }
  }, [anyModalOpen]);

  useEffect(() => {
    if (!isActiveTab) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTab) return;

      if (e.key === 'Escape') {
        if (externalModalOpen) {
          return;
        }
        if (cancelKotTarget) {
          e.preventDefault();
          setCancelKotTarget(null);
        } else if (showCheckoutModal) {
          e.preventDefault();
          if (!checkoutSubmitting) {
            setShowCheckoutModal(false);
          }
        } else if (splitTargetLine) {
          e.preventDefault();
          setSplitTargetLine(null);
        } else if (variantModalState) {
          e.preventDefault();
          setVariantModalState(null);
        } else if (showTableModal) {
          e.preventDefault();
          setShowTableModal(false);
        } else if (searchQuery) {
          e.preventDefault();
          setSearchQuery('');
        }
        return;
      }

      if (anyModalOpen) {
        return;
      }

      if (e.key === 'F1') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F2') {
        e.preventDefault();
        switchChannel('DINE_IN');
      } else if (e.key === 'F3') {
        e.preventDefault();
        switchChannel('TAKEAWAY');
      } else if (e.key === 'F4') {
        e.preventDefault();
        switchChannel('SWIGGY');
      } else if (e.key === 'F5') {
        e.preventDefault();
        switchChannel('ZOMATO');
      } else if (e.key === 'F9') {
        e.preventDefault();
        openCheckoutModal();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  });

  function clearOrderState() {
    setCart([]);
    setActiveOpenOrder(null);
    setSelectedTable(null);
    setRiderCode('');
    setAggregatorPackagingRupees('0');
    setErrorBanner(null);
  }

  function addLineToCart(newLine: Omit<CartLine, 'localId' | 'kotPrintedQty'>, forceSeparate = false) {
    setCart((prev) => {
      if (!forceSeparate) {
        const sig = buildCartLineSignature(
          newLine.menuItemId,
          newLine.variantId,
          newLine.notes,
          newLine.addons,
        );
        const existingIdx = prev.findIndex(
          (l) =>
            buildCartLineSignature(l.menuItemId, l.variantId, l.notes, l.addons) === sig,
        );
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = { ...next[existingIdx], qty: next[existingIdx].qty + newLine.qty };
          return next;
        }
      }
      return [
        ...prev,
        {
          ...newLine,
          localId: createLocalId(),
          kotPrintedQty: 0,
        },
      ];
    });
  }

  function handleMenuItemClick(item: MenuItemWithDetails) {
    if (!isItemSellable(item)) return;
    setErrorBanner(null);
    const hasCustomOptions =
      item.variants.some((v) => v.is_active) || item.addonIds.length > 0;

    if (hasCustomOptions) {
      searchInputRef.current?.blur();
      setVariantModalState({ item });
      return;
    }

    addLineToCart({
      menuItemId: item.id,
      variantId: null,
      itemName: item.name,
      qty: 1,
      baseUnitPricePaise: getChannelPricePaise(item, channel),
      addons: [],
      notes: null,
    });
  }

  function handleSplitLine(line: CartLine) {
    searchInputRef.current?.blur();
    setSplitNoteDraft(line.notes ?? '');
    setSplitTargetLine(line);
  }

  function updateLineQty(line: CartLine, delta: number) {
    const nextQty = line.qty + delta;
    if (line.orderItemId && line.kotPrintedQty > 0 && nextQty < line.kotPrintedQty) {
      searchInputRef.current?.blur();
      setCancelKotTarget({ line, newQty: Math.max(0, nextQty) });
      return;
    }

    setCart((prev) => {
      if (nextQty <= 0) {
        return prev.filter((l) => l.localId !== line.localId);
      }
      return prev.map((l) => (l.localId === line.localId ? { ...l, qty: nextQty } : l));
    });
  }

  function toOrderItemsPayload(): OrderItemInputDto[] {
    return cart.map((line) => ({
      orderItemId: line.orderItemId,
      menuItemId: line.menuItemId,
      variantId: line.variantId,
      qty: line.qty,
      notes: line.notes,
      addons: line.addons.map((a) => ({
        addonId: a.addonId,
        qtyPerItem: a.qtyPerItem,
      })),
    }));
  }

  async function handleHoldOpenOrder() {
    if (holdingRef.current || holdingOrder || cart.length === 0) return;
    setErrorBanner(null);

    if (channel !== 'DINE_IN' && channel !== 'TAKEAWAY') {
      setErrorBanner('Only Dine-In and Takeaway orders can be held.');
      return;
    }
    if (channel === 'DINE_IN' && !selectedTable) {
      openTableModal();
      return;
    }

    holdingRef.current = true;
    setHoldingOrder(true);
    try {
      const savedChannel = channel;
      const savedTable = selectedTable;
      const res = await window.posApi.saveOpenOrder({
        orderId: activeOpenOrder?.id,
        channel,
        orderMode: channel === 'DINE_IN' ? 'TABLE_TAB' : 'COUNTER_PAY',
        tableNumber: channel === 'DINE_IN' ? selectedTable : null,
        staffId: session.staffId,
        items: toOrderItemsPayload(),
        packagingPaise,
        discountPaise,
      });
      clearOrderState();
      onPrintResults(res.printResults);
      onStatusMessage(
        savedChannel === 'DINE_IN'
          ? `Saved ${savedTable} tab & sent KOT`
          : `Held Takeaway Token #${res.order.daily_token ?? res.order.id}`,
      );
      try {
        await onRefreshOpenOrders();
      } catch {
        // Non-blocking: saved order is already cleared from active cart
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to save open order');
    } finally {
      holdingRef.current = false;
      setHoldingOrder(false);
    }
  }

  async function handleSettleConfirm(payload: CheckoutConfirmPayload) {
    const res = await window.posApi.settleOrder({
      orderId: activeOpenOrder?.id,
      channel: activeOpenOrder ? undefined : channel,
      orderMode:
        isAggregator
          ? 'AGGREGATOR'
          : channel === 'DINE_IN' && selectedTable
            ? 'TABLE_TAB'
            : 'COUNTER_PAY',
      tableNumber: channel === 'DINE_IN' ? selectedTable : null,
      externalAggregatorId: payload.externalAggregatorId,
      staffId: session.staffId,
      items: toOrderItemsPayload(),
      packagingPaise: payload.packagingPaise,
      discountPaise: payload.discountPaise,
      ownerPin: payload.ownerPin,
      payments: payload.payments,
      customerPhone: payload.customerPhone,
      customerName: payload.customerName,
    });

    setShowCheckoutModal(false);
    setCheckoutSubmitting(false);
    clearOrderState();
    onPrintResults(res.printResults);
    onStatusMessage(`Settled ${res.result.order.invoice_number ?? 'Order'}`);
    try {
      await onRefreshOpenOrders();
    } catch {
      // Non-blocking: settled order is already cleared from active cart
    }
  }

  function handleSelectTableOrHeld(
    tableOrTakeaway: string,
    existingOrder: OrderWithItems | null,
  ): boolean {
    setErrorBanner(null);
    if (existingOrder) {
      if (hasUnsavedOrderEdits(cart, activeOpenOrder)) {
        if (!window.confirm('Discard unsaved cart items/changes and load this order?')) {
          return false;
        }
      }
      setChannel(existingOrder.channel);
      setActiveOpenOrder(existingOrder);
      setSelectedTable(existingOrder.table_number);
      setCart(hydrateCartFromOrder(existingOrder));
      setRiderCode('');
      setAggregatorPackagingRupees('0');
      return true;
    }

    if (activeOpenOrder) {
      if (hasUnsavedOrderEdits(cart, activeOpenOrder)) {
        if (
          !window.confirm(
            'Discard unsaved items/changes on the current tab and start a new table order?',
          )
        ) {
          return false;
        }
      }
      setActiveOpenOrder(null);
      setCart([]);
    } else if (channel !== 'DINE_IN') {
      setCart((prev) => repriceCartLines(prev, 'DINE_IN', itemById));
      setRiderCode('');
      setAggregatorPackagingRupees('0');
    }
    setChannel('DINE_IN');
    setSelectedTable(tableOrTakeaway);
    return true;
  }

  async function handleMoveOrMerge(fromOrderId: number, targetTable: string) {
    setErrorBanner(null);
    try {
      const updated = await window.posApi.moveOrMergeTable(fromOrderId, targetTable, session.staffId);
      if (!activeOpenOrder && selectedTable === targetTable) {
        setSelectedTable(null);
      } else if (
        activeOpenOrder?.id === fromOrderId ||
        activeOpenOrder?.table_number === targetTable
      ) {
        const unsavedLines = cart.filter((l) => !l.orderItemId);
        setActiveOpenOrder(updated);
        setSelectedTable(updated.table_number);
        setCart([...hydrateCartFromOrder(updated), ...unsavedLines]);
      }
      onStatusMessage(`Moved/Merged tab to ${targetTable}`);
      try {
        await onRefreshOpenOrders();
      } catch {
        // Non-blocking: move/merge state already applied
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to move or merge table');
      throw err;
    }
  }

  async function handlePrintProforma(orderId: number) {
    setErrorBanner(null);
    try {
      const results = await window.posApi.printProforma(orderId);
      onPrintResults(results);
      onStatusMessage('Proforma draft bill queued');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to print proforma bill');
      throw err;
    }
  }

  const channelLabel = CHANNEL_CONFIG.find((c) => c.channel === channel)?.label ?? channel;

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
      {/* Left: Search, Categories & Menu Grid */}
      <div className="flex-1 flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-slate-800 p-4 gap-3">
        {/* Channel Switcher + Search + Tables */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Order channels">
            {CHANNEL_CONFIG.map((cfg) => {
              const active = channel === cfg.channel;
              return (
                <button
                  key={cfg.channel}
                  type="button"
                  onClick={() => switchChannel(cfg.channel)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-1.5 ${
                    active
                      ? 'border-amber-500 bg-amber-500 text-slate-950'
                      : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <span>{cfg.label}</span>
                  <kbd
                    className={`px-1.5 py-0.5 rounded text-[10px] ${
                      active ? 'bg-slate-950/20 text-slate-950' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {cfg.shortcut}
                  </kbd>
                </button>
              );
            })}
          </div>

          {(channel === 'DINE_IN' || channel === 'TAKEAWAY') && (
            <button
              type="button"
              onClick={openTableModal}
              className="px-3 py-2 rounded-xl border border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-bold text-emerald-300 flex items-center gap-1.5"
            >
              <Grid3X3 className="w-4 h-4" />
              {channel === 'DINE_IN' ? (
                <>
                  {selectedTable ? `Table ${selectedTable}` : 'Tables (T1–T12)'}
                  {openOrders.length > 0 && (
                    <span className="ml-1 rounded-full bg-emerald-500 text-slate-950 px-1.5 text-[10px]">
                      {openOrders.length}
                    </span>
                  )}
                </>
              ) : (
                `Held Orders (${takeawayHeldCount})`
              )}
            </button>
          )}

          <div className="relative flex-1 min-w-[210px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="Search menu items"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (anyModalOpen) return;
                if (e.key === 'Enter' && filteredItems.length > 0) {
                  e.preventDefault();
                  handleMenuItemClick(filteredItems[0]);
                }
              }}
              placeholder="Search item or short code (F1)..."
              className="w-full rounded-xl border border-slate-700 bg-slate-900 pl-9 pr-8 py-2 text-sm text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Category Tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 shrink-0">
          <button
            type="button"
            onClick={() => setSelectedCategoryId('ALL')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition ${
              selectedCategoryId === 'ALL'
                ? 'bg-slate-200 text-slate-950'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-600'
            }`}
          >
            All ({catalog.items.length})
          </button>
          {catalog.categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategoryId(cat.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition ${
                selectedCategoryId === cat.id
                  ? 'bg-slate-200 text-slate-950'
                  : 'bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-600'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Menu Item Grid */}
        <div className="flex-1 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 content-start pr-1">
          {filteredItems.map((item) => {
            const price = getChannelPricePaise(item, channel);
            const hasVariants = item.variants.some((v) => v.is_active);
            const sellable = isItemSellable(item);
            return (
              <button
                key={item.id}
                type="button"
                disabled={!sellable}
                onClick={() => handleMenuItemClick(item)}
                className={`rounded-xl border p-3 text-left transition flex flex-col justify-between min-h-[88px] ${
                  sellable
                    ? 'border-slate-800 bg-slate-900 hover:border-amber-500/60 hover:bg-slate-800/80 active:scale-[0.99]'
                    : 'border-slate-800/50 bg-slate-900/40 opacity-45 cursor-not-allowed'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-sm font-semibold text-white leading-snug">
                    {item.name}
                  </span>
                  {item.short_code && (
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                      {item.short_code}
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-400">
                    {hasVariants ? 'From ' : ''}
                    {formatCurrency(price, currencySymbol)}
                  </span>
                  {!item.is_available ? (
                    <span className="text-[10px] text-rose-400">Out of stock</span>
                  ) : !sellable ? (
                    <span className="text-[10px] text-rose-400">Unavailable</span>
                  ) : hasVariants ? (
                    <span className="text-[10px] text-slate-400">Variants</span>
                  ) : null}
                </div>
              </button>
            );
          })}
          {filteredItems.length === 0 && (
            <div className="col-span-full py-12 text-center text-sm text-slate-500">
              No menu items match &ldquo;{searchQuery}&rdquo;.
            </div>
          )}
        </div>
      </div>

      {/* Right: Cart & Actions Panel */}
      <div
        data-testid="cart-panel"
        className="w-full lg:w-[420px] xl:w-[460px] flex flex-col min-h-0 bg-slate-900/60 p-4 gap-3 shrink-0"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <span
              data-testid="active-channel"
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-500/40 text-xs font-bold text-amber-300"
            >
              {channelLabel}
              {channel === 'DINE_IN' && selectedTable ? ` • ${selectedTable}` : ''}
            </span>
            {activeOpenOrder && (
              <span className="text-xs text-emerald-300 font-medium">
                Open Tab #{activeOpenOrder.daily_token ?? activeOpenOrder.id}
              </span>
            )}
          </div>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={clearOrderState}
              className="text-xs text-slate-400 hover:text-rose-300"
            >
              Clear Order
            </button>
          )}
        </div>

        {/* Swiggy / Zomato Panel */}
        {isAggregator && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="agg-rider-code"
                className="block text-[11px] font-semibold text-sky-200 mb-1"
              >
                Rider Pickup Code (4-digit)
              </label>
              <input
                id="agg-rider-code"
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={riderCode}
                onChange={(e) => setRiderCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="e.g. 4829"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm font-bold tracking-widest text-white"
              />
            </div>
            <div>
              <label
                htmlFor="agg-packaging"
                className="block text-[11px] font-semibold text-sky-200 mb-1"
              >
                Packaging / Adj (Rs.)
              </label>
              <input
                id="agg-packaging"
                type="number"
                min="0"
                step="1"
                value={aggregatorPackagingRupees}
                onChange={(e) => setAggregatorPackagingRupees(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white"
              />
            </div>
          </div>
        )}

        {/* Cart Lines */}
        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {cart.length === 0 ? (
            <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center text-slate-500 text-xs px-4">
              <p>Tap menu items or press F1 to search by name / short code.</p>
              <p className="mt-1">F2 Dine-In • F3 Takeaway • F4 Swiggy • F5 Zomato • F9 Checkout</p>
            </div>
          ) : (
            cart.map((line) => {
              const unitPaise = computeLineUnitTotalPaise(line);
              const lineTotalPaise = unitPaise * line.qty;
              const itemDef = itemById.get(line.menuItemId);

              return (
                <div
                  key={line.localId}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white truncate">
                        {line.itemName}
                      </div>
                      {line.addons.length > 0 && (
                        <div className="text-[11px] text-emerald-300">
                          + {line.addons.map((a) => a.name).join(', ')}
                        </div>
                      )}
                      {line.notes && (
                        <div className="text-[11px] text-amber-300">Note: {line.notes}</div>
                      )}
                      {line.kotPrintedQty > 0 && (
                        <div className="text-[10px] text-slate-400">
                          KOT printed: {line.kotPrintedQty}
                        </div>
                      )}
                    </div>
                    <div className="text-sm font-bold text-slate-100 shrink-0">
                      {formatCurrency(lineTotalPaise, currencySymbol)}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Decrease quantity of ${line.itemName}`}
                        onClick={() => updateLineQty(line, -1)}
                        className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs"
                      >
                        -
                      </button>
                      <span className="w-6 text-center text-xs font-bold text-white">
                        {line.qty}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase quantity of ${line.itemName}`}
                        onClick={() => updateLineQty(line, 1)}
                        className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs"
                      >
                        +
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {itemDef && (
                        <button
                          type="button"
                          onClick={() => {
                            searchInputRef.current?.blur();
                            setVariantModalState({
                              item: itemDef,
                              editingLocalId: line.localId,
                              initialVariantId: line.variantId,
                              initialAddons: line.addons,
                              initialNotes: line.notes,
                              initialQty: line.qty,
                              kotPrintedQty: line.kotPrintedQty,
                            });
                          }}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300"
                        >
                          Customize
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleSplitLine(line)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-sky-300 flex items-center gap-1"
                        title="Add identical item with different kitchen notes"
                      >
                        <Split className="w-3 h-3" /> Split Line
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${line.itemName}`}
                        onClick={() => updateLineQty(line, -line.qty)}
                        className="p-1 rounded bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {errorBanner && (
          <div
            role="alert"
            className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
          >
            {errorBanner}
          </div>
        )}

        {/* Totals & Checkout Actions */}
        <div className="border-t border-slate-800 pt-3 space-y-2 text-xs">
          <div className="flex justify-between text-slate-400">
            <span>Subtotal</span>
            <span>{formatCurrency(subtotalPaise, currencySymbol)}</span>
          </div>
          {packagingPaise > 0 && (
            <div className="flex justify-between text-slate-400">
              <span>Packaging</span>
              <span>{formatCurrency(packagingPaise, currencySymbol)}</span>
            </div>
          )}
          {discountPaise > 0 && (
            <div className="flex justify-between text-emerald-300">
              <span>Discount</span>
              <span>-{formatCurrency(discountPaise, currencySymbol)}</span>
            </div>
          )}
          {!isAggregator ? (
            <div className="flex justify-between text-slate-400">
              <span>GST (5% incl.)</span>
              <span>{formatCurrency(totals.cgstPaise + totals.sgstPaise, currencySymbol)}</span>
            </div>
          ) : (
            <div className="flex justify-between text-sky-300">
              <span>GST u/s 9(5)</span>
              <span>Platform</span>
            </div>
          )}
          <div className="flex justify-between text-base font-bold text-amber-400 pt-1">
            <span>Grand Total</span>
            <span>{formatCurrency(totals.totalPaise, currencySymbol)}</span>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            {!isAggregator && (
              <button
                type="button"
                disabled={cart.length === 0 || holdingOrder}
                onClick={() => void handleHoldOpenOrder()}
                className="py-2.5 px-3 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-bold text-white flex items-center justify-center gap-1.5"
              >
                <PauseCircle className="w-4 h-4 text-amber-400" />
                {holdingOrder ? 'Saving...' : 'Hold / Save KOT'}
              </button>
            )}

            <button
              type="button"
              disabled={cart.length === 0 || holdingOrder}
              onClick={openCheckoutModal}
              className={`py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-xs font-bold text-slate-950 flex items-center justify-center gap-1.5 ${
                isAggregator ? 'col-span-2' : ''
              }`}
            >
              <Plus className="w-4 h-4" />
              Checkout (F9)
            </button>
          </div>

          {activeOpenOrder && (
            <button
              type="button"
              onClick={() => void handlePrintProforma(activeOpenOrder.id).catch(() => undefined)}
              className="w-full py-2 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-slate-300 flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" /> Print Proforma Draft Bill
            </button>
          )}
        </div>
      </div>

      {/* Modals */}
      {variantModalState && (
        <VariantAddonModal
          item={variantModalState.item}
          allAddons={catalog.addons}
          channel={channel}
          currencySymbol={currencySymbol}
          initialVariantId={variantModalState.initialVariantId}
          initialAddons={variantModalState.initialAddons}
          initialNotes={variantModalState.initialNotes}
          initialQty={variantModalState.initialQty}
          kotPrintedQty={variantModalState.kotPrintedQty}
          confirmLabel={variantModalState.editingLocalId ? 'Update Line' : 'Add to Order'}
          onCancel={() => setVariantModalState(null)}
          onConfirm={({ variant, addons, notes, qty }) => {
            const item = variantModalState.item;
            const basePrice = variant
              ? getChannelPricePaise(variant, channel)
              : getChannelPricePaise(item, channel);
            const itemName = variant ? `${item.name} (${variant.name})` : item.name;
            const nextVariantId = variant?.id ?? null;

            if (variantModalState.editingLocalId) {
              setCart((prev) =>
                prev.map((l) => {
                  if (l.localId !== variantModalState.editingLocalId) return l;

                  if (l.kotPrintedQty > 0) {
                    return {
                      ...l,
                      qty: Math.max(l.kotPrintedQty, qty),
                    };
                  }

                  const prevAddonSig = l.addons
                    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
                    .sort()
                    .join(',');
                  const nextAddonSig = addons
                    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
                    .sort()
                    .join(',');
                  const variantOrAddonsChanged =
                    nextVariantId !== l.variantId || prevAddonSig !== nextAddonSig;

                  return {
                    ...l,
                    orderItemId: variantOrAddonsChanged ? undefined : l.orderItemId,
                    variantId: nextVariantId,
                    itemName,
                    baseUnitPricePaise: basePrice,
                    addons,
                    notes,
                    qty,
                  };
                }),
              );
            } else {
              addLineToCart({
                menuItemId: item.id,
                variantId: nextVariantId,
                itemName,
                qty,
                baseUnitPricePaise: basePrice,
                addons,
                notes,
              });
            }
            setVariantModalState(null);
          }}
        />
      )}

      {splitTargetLine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Split Line Kitchen Notes"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-3"
          >
            <h3 className="text-base font-bold text-white">Kitchen Note for Split Line</h3>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_KITCHEN_NOTES.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() =>
                    setSplitNoteDraft((prev) => {
                      const parts = prev
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean);
                      if (parts.some((p) => p.toLowerCase() === chip.toLowerCase())) {
                        return parts.filter((p) => p.toLowerCase() !== chip.toLowerCase()).join(', ');
                      }
                      return [...parts, chip].join(', ');
                    })
                  }
                  className="rounded-full border border-slate-700 bg-slate-800 hover:border-amber-400 px-3 py-1 text-xs text-slate-200"
                >
                  {chip}
                </button>
              ))}
            </div>
            <input
              type="text"
              aria-label="Split line note"
              value={splitNoteDraft}
              onChange={(e) => setSplitNoteDraft(e.target.value)}
              placeholder="Enter kitchen note..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSplitTargetLine(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const trimmed = splitNoteDraft.trim() || null;
                  const source = splitTargetLine;
                  const clonedLine: CartLine = {
                    ...source,
                    localId: createLocalId(),
                    orderItemId: undefined,
                    kotPrintedQty: 0,
                    qty: 1,
                    notes: trimmed,
                  };
                  setCart((prev) => {
                    const idx = prev.findIndex((l) => l.localId === source.localId);
                    if (idx < 0) return [...prev, clonedLine];
                    const next = [...prev];
                    next.splice(idx + 1, 0, clonedLine);
                    return next;
                  });
                  setSplitTargetLine(null);
                }}
                className="px-4 py-1.5 rounded-lg bg-amber-500 text-xs font-bold text-slate-950"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {showTableModal && (
        <TableGridModal
          openOrders={openOrders}
          selectedTable={selectedTable}
          activeOpenOrder={activeOpenOrder}
          currencySymbol={currencySymbol}
          onSelectTable={handleSelectTableOrHeld}
          onMoveOrMerge={handleMoveOrMerge}
          onPrintProforma={handlePrintProforma}
          onClose={() => setShowTableModal(false)}
        />
      )}

      {showCheckoutModal && (
        <CheckoutModal
          channel={channel}
          currencySymbol={currencySymbol}
          subtotalPaise={subtotalPaise}
          initialPackagingPaise={packagingPaise}
          initialDiscountPaise={discountPaise}
          existingDiscountApproved={Boolean(activeOpenOrder?.discount_approved_by_staff_id)}
          initialRiderCode={riderCode}
          tableNumber={selectedTable}
          onCancel={() => {
            if (!checkoutSubmitting) {
              setShowCheckoutModal(false);
            }
          }}
          onConfirmSettle={handleSettleConfirm}
          onSubmittingChange={setCheckoutSubmitting}
        />
      )}

      {cancelKotTarget && activeOpenOrder && cancelKotTarget.line.orderItemId && (
        <OwnerPinModal
          title="Cancel KOT Item"
          description={`Reduce "${cancelKotTarget.line.itemName}" from ${cancelKotTarget.line.kotPrintedQty} to ${cancelKotTarget.newQty} and print CANCEL KOT.`}
          requireReason
          reasonLabel="Cancellation Reason"
          confirmLabel="Approve & Print Cancel KOT"
          onCancel={() => setCancelKotTarget(null)}
          onConfirm={async (ownerPin, reason) => {
            const cancelledOrderItemId = cancelKotTarget.line.orderItemId!;
            const res = await window.posApi.cancelKotItem(
              activeOpenOrder.id,
              cancelledOrderItemId,
              cancelKotTarget.newQty,
              reason,
              ownerPin,
            );
            onPrintResults(res.printResults);
            const updatedServerLine = res.order.items.find(
              (item) => item.id === cancelledOrderItemId,
            );
            setActiveOpenOrder(res.order);
            setCart((prev) => {
              if (!updatedServerLine) {
                return prev.filter((l) => l.orderItemId !== cancelledOrderItemId);
              }
              const hydrated = hydrateCartFromOrder({
                ...res.order,
                items: [updatedServerLine],
              })[0];
              return prev.map((l) =>
                l.orderItemId === cancelledOrderItemId ? { ...hydrated, localId: l.localId } : l,
              );
            });
            setCancelKotTarget(null);
            onStatusMessage(`Cancelled KOT item (${reason})`);
            try {
              await onRefreshOpenOrders();
            } catch {
              // Non-blocking: cart and activeOpenOrder already reflect res.order
            }
          }}
        />
      )}
    </div>
  );
}
