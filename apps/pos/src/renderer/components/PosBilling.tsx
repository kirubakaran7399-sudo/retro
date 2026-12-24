import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Grid3X3, Pencil, X } from 'lucide-react';
import {
  calculateOrderTotals,
  formatCurrency,
  parseRupeesToPaise,
  SPECIAL_99_OFFER_CATEGORY_NAME,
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
  computeLineUnitTotalPaise,
  getChannelPricePaise,
  type CartAddonSelection,
  type CartLine,
} from '../types';
import { CheckoutModal, type CheckoutConfirmPayload } from './CheckoutModal';
import { MenuCatalogPane } from './MenuCatalogPane';
import { OwnerPinModal } from './OwnerPinModal';
import { TableGridModal } from './TableGridModal';
import { VariantAddonModal } from './VariantAddonModal';
import {
  ConfirmModal,
  humanizePosError,
  normalizeDecimalRupeesOnBlur,
  sanitizeDecimalRupeesInput,
  useDialogFocusTrap,
} from '../utils/posUi';

const UI_CURRENCY = '₹';

interface BillingCartLine extends CartLine {
  discountPaise: number;
}

interface PosBillingProps {
  session: StaffSession;
  catalog: CatalogData;
  settings: RestaurantSettings;
  openOrders: OrderWithItems[];
  isLoading?: boolean;
  externalModalOpen?: boolean;
  isActiveTab?: boolean;
  onRefreshOpenOrders: () => Promise<void>;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
  onOpenShortcuts?: () => void;
  onOpenSettings?: () => void;
  hasUnsavedDraftRef?: React.MutableRefObject<boolean>;
}

const CHANNEL_PILLS: Array<{ channel: Channel; label: string }> = [
  { channel: 'DINE_IN', label: 'Dine-In' },
  { channel: 'TAKEAWAY', label: 'Takeaway' },
  { channel: 'SWIGGY', label: 'Swiggy' },
  { channel: 'ZOMATO', label: 'Zomato' },
];

function createLocalId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildBillingLineSignature(
  menuItemId: number,
  variantId: number | null,
  notes: string | null,
  addons: CartAddonSelection[],
  discountPaise: number,
): string {
  const addonSig = addons
    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
    .sort()
    .join(',');
  return `${menuItemId}|${variantId ?? ''}|${(notes ?? '').trim()}|${discountPaise}|${addonSig}`;
}

function buildAddonSignature(addons: Array<{ addonId: number; qtyPerItem: number }>): string {
  return addons
    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
    .sort()
    .join(',');
}

function hydrateCartFromOrder(order: OrderWithItems): BillingCartLine[] {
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
    discountPaise: item.discount_paise ?? 0,
  }));
}

function isItemSellable(item: MenuItemWithDetails): boolean {
  return item.is_available && (!item.has_variants || item.variants.some((v) => v.is_active));
}

function isCartLineSellable(
  line: BillingCartLine,
  itemById: Map<number, MenuItemWithDetails>,
): boolean {
  const item = itemById.get(line.menuItemId);
  if (!item || !item.is_available) return false;
  if (line.variantId !== null) {
    const variant = item.variants.find((v) => v.id === line.variantId);
    return Boolean(variant?.is_active);
  }
  return !item.has_variants;
}

function hasUnsavedOrderEdits(
  cart: BillingCartLine[],
  activeOpenOrder: OrderWithItems | null,
): boolean {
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
    if ((line.discountPaise ?? 0) !== (serverItem.discount_paise ?? 0)) return true;
    const serverAddonSig = buildAddonSignature(
      (serverItem.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
    );
    if (buildAddonSignature(line.addons) !== serverAddonSig) return true;
  }
  return false;
}

function repriceCartLines(
  lines: BillingCartLine[],
  nextChannel: Channel,
  itemById: Map<number, MenuItemWithDetails>,
): BillingCartLine[] {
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
    const nextUnitTotal =
      nextPrice + line.addons.reduce((acc, a) => acc + a.pricePaise * a.qtyPerItem, 0);
    const maxDiscount = nextUnitTotal * line.qty;
    return {
      ...line,
      baseUnitPricePaise: nextPrice,
      discountPaise: Math.min(line.discountPaise, maxDiscount),
    };
  });
}

function formatSignedRoundOff(paise: number): string {
  if (paise > 0) return `+${formatCurrency(paise, UI_CURRENCY)}`;
  return formatCurrency(paise, UI_CURRENCY);
}

function formatElapsedCompact(createdAt: string): string {
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return '';
  const diffMins = Math.max(0, Math.floor((Date.now() - parsed) / 60_000));
  if (diffMins < 60) return `${diffMins}m`;
  const hrs = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function sanitizeDecimalRupees(raw: string): string {
  return sanitizeDecimalRupeesInput(raw);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function PosBilling({
  session,
  catalog,
  settings,
  openOrders,
  isLoading = false,
  externalModalOpen = false,
  isActiveTab = true,
  onRefreshOpenOrders,
  onPrintResults,
  onStatusMessage,
  onOpenShortcuts,
  onOpenSettings,
  hasUnsavedDraftRef,
}: PosBillingProps) {
  const [channel, setChannel] = useState<Channel>('DINE_IN');
  const [cart, setCart] = useState<BillingCartLine[]>([]);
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
    initialDiscountPaise?: number;
    kotPrintedQty?: number;
  } | null>(null);

  const [splitTargetLine, setSplitTargetLine] = useState<BillingCartLine | null>(null);
  const splitDialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocusTrap(splitDialogRef, Boolean(splitTargetLine));
  const [splitNoteDraft, setSplitNoteDraft] = useState('');
  const [tableModalIntent, setTableModalIntent] = useState<'SELECT' | 'HOLD' | 'CHECKOUT' | null>(null);
  const showTableModal = tableModalIntent !== null;
  const [showHeldPopover, setShowHeldPopover] = useState(false);
  const [searchClearNonce, setSearchClearNonce] = useState(0);
  const [showCheckoutModal, setShowCheckoutModal] = useState(false);
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);
  const [pendingOwnerApproval, setPendingOwnerApproval] = useState<
    { kind: 'HOLD'; tableNumber: string | null } | { kind: 'PROFORMA'; orderId: number } | null
  >(null);

  const [cancelKotTarget, setCancelKotTarget] = useState<{
    line: BillingCartLine;
    newQty: number;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  const [holdingOrder, setHoldingOrder] = useState(false);
  const holdingRef = useRef(false);
  const [movingOrder, setMovingOrder] = useState(false);
  const movingRef = useRef(false);
  const observedActiveOrderIdRef = useRef<number | null>(null);
  const cartVersionRef = useRef(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

  function bumpCartVersion() {
    cartVersionRef.current += 1;
  }

  const anyModalOpen = Boolean(
    externalModalOpen ||
      pendingConfirm ||
      cancelKotTarget ||
      pendingOwnerApproval ||
      showCheckoutModal ||
      splitTargetLine ||
      variantModalState ||
      showTableModal,
  );

  const dineInOpenCount = useMemo(
    () => openOrders.filter((o) => o.channel === 'DINE_IN').length,
    [openOrders],
  );

  const takeawayHeldOrders = useMemo(
    () => openOrders.filter((o) => o.channel === 'TAKEAWAY'),
    [openOrders],
  );

  const heldPopoverOpen =
    channel === 'TAKEAWAY' && showHeldPopover && takeawayHeldOrders.length > 0;

  useEffect(() => {
    if (showHeldPopover && (channel !== 'TAKEAWAY' || takeawayHeldOrders.length === 0)) {
      setShowHeldPopover(false);
    }
  }, [showHeldPopover, channel, takeawayHeldOrders.length]);

  const itemById = useMemo(
    () => new Map(catalog.items.map((item) => [item.id, item])),
    [catalog.items],
  );

  const currencySymbol = settings.currency_symbol || 'Rs.';
  const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
  const gstLiability: GstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';
  const isValidRiderCode = /^\d{4}$/.test(riderCode.trim());

  const subtotalPaise = useMemo(
    () => cart.reduce((sum, line) => sum + computeLineUnitTotalPaise(line) * line.qty, 0),
    [cart],
  );

  const lineDiscountPaise = useMemo(
    () => cart.reduce((sum, line) => sum + (line.discountPaise ?? 0), 0),
    [cart],
  );

  const packagingPaise = useMemo(() => {
    if (isAggregator) {
      return parseRupeesToPaise(aggregatorPackagingRupees) ?? 0;
    }
    return activeOpenOrder?.packaging_paise ?? 0;
  }, [isAggregator, aggregatorPackagingRupees, activeOpenOrder]);

  const orderLevelDiscountPaise = useMemo(() => {
    if (!activeOpenOrder) return 0;
    const savedLineDiscounts = activeOpenOrder.items.reduce(
      (sum, item) => sum + (item.discount_paise ?? 0),
      0,
    );
    return Math.max(0, activeOpenOrder.discount_paise - savedLineDiscounts);
  }, [activeOpenOrder]);

  const totalDiscountPaise = useMemo(
    () => Math.min(lineDiscountPaise + orderLevelDiscountPaise, subtotalPaise + packagingPaise),
    [lineDiscountPaise, orderLevelDiscountPaise, subtotalPaise, packagingPaise],
  );

  const totals = useMemo(
    () =>
      calculateOrderTotals({
        subtotalPaise,
        packagingPaise,
        discountPaise: totalDiscountPaise,
        gstLiability,
        gstEnabled: settings.gst_enabled,
      }),
    [subtotalPaise, packagingPaise, totalDiscountPaise, gstLiability, settings.gst_enabled],
  );

  const activeOrderUnsavedEdits = useMemo(
    () => Boolean(activeOpenOrder && hasUnsavedOrderEdits(cart, activeOpenOrder)),
    [cart, activeOpenOrder],
  );

  const discountIsPreApproved = useMemo(() => {
    if (totalDiscountPaise === 0) return true;
    return Boolean(
      activeOpenOrder?.discount_approved_by_staff_id &&
        totalDiscountPaise <= activeOpenOrder.discount_paise,
    );
  }, [activeOpenOrder, totalDiscountPaise]);

  const clearOrderState = useCallback(() => {
    cartVersionRef.current += 1;
    setCart([]);
    setActiveOpenOrder(null);
    setSelectedTable(null);
    setRiderCode('');
    setAggregatorPackagingRupees('0');
    setShowHeldPopover(false);
    setErrorBanner(null);
  }, []);

  // Sync activeOpenOrder only when an already-observed order disappears externally (e.g., Launch Day Reset)
  useEffect(() => {
    if (!activeOpenOrder) {
      observedActiveOrderIdRef.current = null;
      return;
    }
    const stillExists = openOrders.some((o) => o.id === activeOpenOrder.id);
    if (stillExists) {
      observedActiveOrderIdRef.current = activeOpenOrder.id;
      return;
    }
    if (
      observedActiveOrderIdRef.current === activeOpenOrder.id &&
      !holdingRef.current &&
      !movingRef.current
    ) {
      observedActiveOrderIdRef.current = null;
      clearOrderState();
      setShowCheckoutModal(false);
      setCheckoutSubmitting(false);
      setCancelKotTarget(null);
      setVariantModalState(null);
      setSplitTargetLine(null);
      setPendingOwnerApproval(null);
      setTableModalIntent(null);
    }
  }, [openOrders, activeOpenOrder, clearOrderState]);

  useEffect(() => {
    if (!hasUnsavedDraftRef) return;
    hasUnsavedDraftRef.current = hasUnsavedOrderEdits(cart, activeOpenOrder);
  }, [cart, activeOpenOrder, hasUnsavedDraftRef]);

  useEffect(() => {
    return () => {
      if (hasUnsavedDraftRef) {
        hasUnsavedDraftRef.current = false;
      }
    };
  }, [hasUnsavedDraftRef]);

  useEffect(() => {
    if (anyModalOpen) {
      searchInputRef.current?.blur();
    }
  }, [anyModalOpen]);

  function openCheckoutModal() {
    if (cart.length === 0 || holdingRef.current || holdingOrder || movingRef.current) return;
    if (channel === 'DINE_IN' && !selectedTable) {
      openTableModal('CHECKOUT');
      return;
    }
    if (isAggregator && !isValidRiderCode) {
      setErrorBanner('Enter a 4-digit Rider Pickup Code before confirming.');
      return;
    }
    setErrorBanner(null);
    setShowHeldPopover(false);
    searchInputRef.current?.blur();
    setCheckoutSubmitting(false);
    setShowCheckoutModal(true);
  }

  function openTableModal(intent: 'SELECT' | 'HOLD' | 'CHECKOUT' = 'SELECT') {
    if (holdingRef.current || holdingOrder || movingRef.current) return;
    setShowHeldPopover(false);
    searchInputRef.current?.blur();
    setTableModalIntent(intent);
  }

  function switchChannel(nextChannel: Channel, openTableAfter = false): boolean {
    if (holdingRef.current || holdingOrder || movingRef.current) return false;
    setShowHeldPopover(false);
    if (nextChannel === channel) {
      if (openTableAfter && nextChannel === 'DINE_IN') {
        openTableModal('SELECT');
      }
      return true;
    }
    setErrorBanner(null);

    const nextIsAggregator = nextChannel === 'SWIGGY' || nextChannel === 'ZOMATO';
    const stayBothAggregators = isAggregator && nextIsAggregator;
    const clearedActiveOrder = Boolean(activeOpenOrder && activeOpenOrder.channel !== nextChannel);

    const applyChannelSwitch = () => {
      if (clearedActiveOrder) {
        bumpCartVersion();
        setActiveOpenOrder(null);
        setSelectedTable(null);
        setCart([]);
      } else {
        bumpCartVersion();
        if (nextChannel !== 'DINE_IN') {
          setSelectedTable(null);
        }
        const filteredCart = nextIsAggregator
          ? cart.filter((line) => {
              const def = itemById.get(line.menuItemId);
              if (!def) return true;
              const cat = catalog.categories.find((c) => c.id === def.category_id);
              return (
                cat?.name.trim().toLowerCase() !== SPECIAL_99_OFFER_CATEGORY_NAME.toLowerCase()
              );
            })
          : cart;
        const removedOfferCount = cart.length - filteredCart.length;
        setCart(repriceCartLines(filteredCart, nextChannel, itemById));
        if (removedOfferCount > 0) {
          onStatusMessage(
            `Removed ${removedOfferCount} Special ₹99 Offer item(s) — available for Dine-In & Takeaway only.`,
          );
        }
      }

      if (!stayBothAggregators || clearedActiveOrder) {
        setRiderCode('');
        setAggregatorPackagingRupees('0');
      }
      setChannel(nextChannel);
      if (openTableAfter && nextChannel === 'DINE_IN') {
        openTableModal('SELECT');
      }
    };

    if (
      activeOpenOrder &&
      activeOpenOrder.channel !== nextChannel &&
      hasUnsavedOrderEdits(cart, activeOpenOrder)
    ) {
      searchInputRef.current?.blur();
      setPendingConfirm({
        title: 'Discard unsaved changes?',
        message: 'Discard unsaved cart items/changes and switch channel?',
        confirmLabel: 'Discard & Switch',
        cancelLabel: 'Keep Working',
        onConfirm: applyChannelSwitch,
      });
      return false;
    }

    if (
      !activeOpenOrder &&
      channel === 'DINE_IN' &&
      nextChannel !== 'DINE_IN' &&
      selectedTable !== null &&
      cart.length > 0
    ) {
      const nextLabel = CHANNEL_PILLS.find((c) => c.channel === nextChannel)?.label ?? nextChannel;
      searchInputRef.current?.blur();
      setPendingConfirm({
        title: 'Clear selected table?',
        message: `Switch to ${nextLabel} and clear selected table ${selectedTable}? Your cart items will stay with updated prices.`,
        confirmLabel: 'Clear Table & Switch',
        cancelLabel: 'Keep Table',
        onConfirm: applyChannelSwitch,
      });
      return false;
    }

    applyChannelSwitch();
    return true;
  }

  function addLineToCart(
    newLine: Omit<BillingCartLine, 'localId' | 'kotPrintedQty'>,
    forceSeparate = false,
  ) {
    bumpCartVersion();
    setCart((prev) => {
      if (!forceSeparate) {
        const sig = buildBillingLineSignature(
          newLine.menuItemId,
          newLine.variantId,
          newLine.notes,
          newLine.addons,
          newLine.discountPaise,
        );
        const existingIdx = prev.findIndex(
          (l) =>
            buildBillingLineSignature(
              l.menuItemId,
              l.variantId,
              l.notes,
              l.addons,
              l.discountPaise,
            ) === sig,
        );
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = {
            ...next[existingIdx],
            qty: next[existingIdx].qty + newLine.qty,
          };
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

  function handleMenuItemClick(item: MenuItemWithDetails): boolean {
    if (!isItemSellable(item) || holdingRef.current || holdingOrder || movingRef.current) {
      return false;
    }
    setErrorBanner(null);
    setShowHeldPopover(false);

    // Locked decision: open VariantAddonModal on click only when item.has_variants is true;
    // single-price items 1-click add qty: 1 (even if add-ons exist; Row Customize pencil handles add-ons/notes/discounts).
    if (item.has_variants) {
      setVariantModalState({ item });
      return false;
    }

    addLineToCart({
      menuItemId: item.id,
      variantId: null,
      itemName: item.name,
      qty: 1,
      baseUnitPricePaise: getChannelPricePaise(item, channel),
      addons: [],
      notes: null,
      discountPaise: 0,
    });
    return true;
  }

  function openSplitDialogForLine(line: BillingCartLine) {
    if (holdingRef.current || holdingOrder) return;
    searchInputRef.current?.blur();
    setSplitNoteDraft(line.notes ?? '');
    setSplitTargetLine(line);
  }

  function updateLineQty(line: BillingCartLine, delta: number) {
    if (holdingRef.current || holdingOrder) return;
    if (delta > 0 && !isCartLineSellable(line, itemById)) return;
    const nextQty = line.qty + delta;
    if (line.orderItemId && line.kotPrintedQty > 0 && nextQty < line.kotPrintedQty) {
      searchInputRef.current?.blur();
      setCancelKotTarget({ line, newQty: Math.max(0, nextQty) });
      return;
    }

    bumpCartVersion();
    setCart((prev) => {
      if (nextQty <= 0) {
        return prev.filter((l) => l.localId !== line.localId);
      }
      return prev.map((l) => {
        if (l.localId !== line.localId) return l;
        const unitPaise = computeLineUnitTotalPaise(l);
        const maxDiscount = unitPaise * nextQty;
        return {
          ...l,
          qty: nextQty,
          discountPaise: Math.min(l.discountPaise, maxDiscount),
        };
      });
    });
  }

  function toOrderItemsPayload(lines: BillingCartLine[] = cart): OrderItemInputDto[] {
    return lines.map((line) => ({
      orderItemId: line.orderItemId,
      menuItemId: line.menuItemId,
      variantId: line.variantId,
      qty: line.qty,
      discountPaise: line.discountPaise > 0 ? line.discountPaise : 0,
      notes: line.notes,
      addons: line.addons.map((a) => ({
        addonId: a.addonId,
        qtyPerItem: a.qtyPerItem,
      })),
    }));
  }

  async function executeSaveOpenOrder(
    overrideOwnerPin?: string,
    keepOrderLoadedAfterSave = false,
    throwOnError = false,
    overrideTableNumber?: string | null,
  ): Promise<OrderWithItems | null> {
    if (holdingRef.current || movingRef.current || cart.length === 0) return null;
    if (channel !== 'DINE_IN' && channel !== 'TAKEAWAY') {
      setErrorBanner('Only Dine-In and Takeaway orders can be held.');
      return null;
    }
    const effectiveTable = overrideTableNumber ?? selectedTable;
    if (channel === 'DINE_IN' && !effectiveTable) {
      openTableModal('HOLD');
      return null;
    }

    const versionAtStart = cartVersionRef.current;
    const savedChannel = channel;
    const savedTable = effectiveTable;
    const effectiveOwnerPin = overrideOwnerPin ?? undefined;

    holdingRef.current = true;
    setHoldingOrder(true);
    setErrorBanner(null);

    try {
      const res = await window.posApi.saveOpenOrder({
        orderId: activeOpenOrder?.id,
        channel: savedChannel,
        orderMode: savedChannel === 'DINE_IN' ? 'TABLE_TAB' : 'COUNTER_PAY',
        tableNumber: savedChannel === 'DINE_IN' ? savedTable : null,
        staffId: session.staffId,
        items: toOrderItemsPayload(),
        packagingPaise,
        discountPaise: orderLevelDiscountPaise,
        ownerPin: effectiveOwnerPin,
        skipKot: savedChannel === 'TAKEAWAY' ? true : undefined,
      });

      if (keepOrderLoadedAfterSave) {
        if (cartVersionRef.current === versionAtStart) {
          setActiveOpenOrder(res.order);
          setSelectedTable(res.order.table_number);
          setCart(hydrateCartFromOrder(res.order));
        }
      } else if (cartVersionRef.current === versionAtStart) {
        clearOrderState();
      }

      onPrintResults(res.printResults);
      onStatusMessage(
        savedChannel === 'DINE_IN'
          ? `Saved ${savedTable} tab & sent KOT`
          : `Held Takeaway ${res.order.daily_token ? `Token #${res.order.daily_token}` : `#${res.order.id}`}`,
      );

      try {
        await onRefreshOpenOrders();
      } catch {
        // Non-blocking: saved order state already applied
      }
      return res.order;
    } catch (err) {
      const msg = humanizePosError(err, 'Failed to save open order');
      if (throwOnError) {
        throw new Error(msg);
      }
      setErrorBanner(msg);
      return null;
    } finally {
      holdingRef.current = false;
      setHoldingOrder(false);
    }
  }

  async function handleHoldOpenOrder() {
    if (holdingRef.current || holdingOrder || movingRef.current || cart.length === 0) return;
    setErrorBanner(null);
    setShowHeldPopover(false);

    if (channel !== 'DINE_IN' && channel !== 'TAKEAWAY') {
      setErrorBanner('Only Dine-In and Takeaway orders can be held.');
      return;
    }
    if (channel === 'DINE_IN' && !selectedTable) {
      openTableModal('HOLD');
      return;
    }

    if (totalDiscountPaise > 0 && !discountIsPreApproved) {
      searchInputRef.current?.blur();
      setPendingOwnerApproval({ kind: 'HOLD', tableNumber: selectedTable });
      return;
    }

    await executeSaveOpenOrder();
  }

  async function handleSaveActiveForProforma(targetOrderId: number): Promise<OrderWithItems | null> {
    if (cart.length === 0) {
      throw new Error('Add at least one item before saving and printing Proforma.');
    }
    if (totalDiscountPaise > 0 && !discountIsPreApproved) {
      searchInputRef.current?.blur();
      setTableModalIntent(null);
      setPendingOwnerApproval({ kind: 'PROFORMA', orderId: targetOrderId });
      return null;
    }
    return executeSaveOpenOrder(undefined, true, true);
  }

  async function handleSettleConfirm(payload: CheckoutConfirmPayload) {
    if (channel === 'DINE_IN' && !selectedTable) {
      throw new Error('Select a table (T1–T12) before settling a Dine-In order.');
    }
    const unsavedEdits = hasUnsavedOrderEdits(cart, activeOpenOrder);
    const res = await window.posApi.settleOrder({
      orderId: activeOpenOrder?.id,
      channel: activeOpenOrder ? undefined : channel,
      orderMode: isAggregator
        ? 'AGGREGATOR'
        : channel === 'DINE_IN'
          ? 'TABLE_TAB'
          : 'COUNTER_PAY',
      tableNumber: channel === 'DINE_IN' ? selectedTable : null,
      externalAggregatorId: payload.externalAggregatorId,
      staffId: session.staffId,
      items: unsavedEdits ? toOrderItemsPayload() : undefined,
      packagingPaise: payload.packagingPaise,
      discountPaise: payload.discountPaise,
      ownerPin: payload.ownerPin ?? undefined,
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
      // Non-blocking: settled order already cleared from active cart
    }
  }

  function handleSelectTableOrHeld(
    tableOrTakeaway: string,
    existingOrder: OrderWithItems | null,
    options?: { skipUnsavedConfirm?: boolean },
  ): boolean {
    if (holdingRef.current || holdingOrder || movingRef.current) return false;
    setErrorBanner(null);
    setShowHeldPopover(false);
    const currentIntent = tableModalIntent;

    if (existingOrder) {
      if (activeOpenOrder && existingOrder.id === activeOpenOrder.id) {
        setTableModalIntent(null);
        if (currentIntent === 'HOLD') {
          void handleHoldOpenOrder();
        } else if (currentIntent === 'CHECKOUT') {
          openCheckoutModal();
        }
        return true;
      }

      const applyLoadExisting = () => {
        bumpCartVersion();
        setChannel(existingOrder.channel);
        setActiveOpenOrder(existingOrder);
        setSelectedTable(existingOrder.table_number);
        setCart(hydrateCartFromOrder(existingOrder));
        setRiderCode('');
        setAggregatorPackagingRupees('0');
        setTableModalIntent(null);
      };

      if (hasUnsavedOrderEdits(cart, activeOpenOrder)) {
        searchInputRef.current?.blur();
        setTableModalIntent(null);
        setPendingConfirm({
          title: 'Discard unsaved changes?',
          message: 'Discard unsaved cart items/changes and load this order?',
          confirmLabel: 'Discard & Load',
          cancelLabel: 'Keep Working',
          onConfirm: applyLoadExisting,
        });
        return false;
      }
      applyLoadExisting();
      return true;
    }

    if (activeOpenOrder) {
      const applyStartNewTable = () => {
        bumpCartVersion();
        setActiveOpenOrder(null);
        setCart([]);
        setChannel('DINE_IN');
        setSelectedTable(tableOrTakeaway);
        setTableModalIntent(null);
      };

      if (!options?.skipUnsavedConfirm && hasUnsavedOrderEdits(cart, activeOpenOrder)) {
        searchInputRef.current?.blur();
        setTableModalIntent(null);
        setPendingConfirm({
          title: 'Discard unsaved changes?',
          message: 'Discard unsaved items/changes on the current tab and start a new table order?',
          confirmLabel: 'Discard & Switch Table',
          cancelLabel: 'Keep Working',
          onConfirm: applyStartNewTable,
        });
        return false;
      }
      applyStartNewTable();
      return true;
    } else if (channel !== 'DINE_IN') {
      bumpCartVersion();
      setCart((prev) => repriceCartLines(prev, 'DINE_IN', itemById));
      setRiderCode('');
      setAggregatorPackagingRupees('0');
    }
    setChannel('DINE_IN');
    setSelectedTable(tableOrTakeaway);
    setTableModalIntent(null);

    if (currentIntent === 'HOLD' && cart.length > 0) {
      if (totalDiscountPaise > 0 && !discountIsPreApproved) {
        searchInputRef.current?.blur();
        setPendingOwnerApproval({ kind: 'HOLD', tableNumber: tableOrTakeaway });
      } else {
        void executeSaveOpenOrder(undefined, false, false, tableOrTakeaway);
      }
    } else if (currentIntent === 'CHECKOUT' && cart.length > 0) {
      searchInputRef.current?.blur();
      setCheckoutSubmitting(false);
      setShowCheckoutModal(true);
    }

    return true;
  }

  async function handleMoveOrMerge(fromOrderId: number, targetTable: string) {
    if (holdingRef.current || movingRef.current) {
      throw new Error('Another table operation is already in progress.');
    }
    setErrorBanner(null);
    movingRef.current = true;
    setMovingOrder(true);
    const prevActive = activeOpenOrder;
    const prevSelectedTable = selectedTable;
    const prevCart = cart;
    const versionAtStart = cartVersionRef.current;

    try {
      const updated = await window.posApi.moveOrMergeTable(
        fromOrderId,
        targetTable,
        session.staffId,
      );

      if (cartVersionRef.current === versionAtStart) {
        if (!prevActive && prevSelectedTable === targetTable) {
          setSelectedTable(null);
        } else if (
          prevActive &&
          (prevActive.id === fromOrderId || prevActive.table_number === targetTable)
        ) {
          const previousServerById = new Map(prevActive.items.map((item) => [item.id, item]));
          const localByOrderItemId = new Map(
            prevCart
              .filter((l) => l.orderItemId !== undefined)
              .map((l) => [l.orderItemId!, l]),
          );
          const unsavedNewLines = prevCart.filter((l) => !l.orderItemId);
          const hydratedServerLines = hydrateCartFromOrder(updated);

          // Preserve unsaved qty/note/discount edits on existing orderItemId lines
          const mergedLines: BillingCartLine[] = [];
          for (const hLine of hydratedServerLines) {
            const prevLocal = hLine.orderItemId
              ? localByOrderItemId.get(hLine.orderItemId)
              : undefined;
            const prevServer = hLine.orderItemId
              ? previousServerById.get(hLine.orderItemId)
              : undefined;

            // If line existed locally on same/merged source order and was deleted locally (unprinted), keep deletion
            if (
              (prevActive.id === updated.id || prevActive.id === fromOrderId) &&
              hLine.orderItemId &&
              previousServerById.has(hLine.orderItemId) &&
              !prevLocal &&
              hLine.kotPrintedQty === 0
            ) {
              continue;
            }

            if (prevLocal && prevServer) {
              const qtyDelta = prevLocal.qty - prevServer.qty;
              const nextQty = Math.max(hLine.kotPrintedQty, hLine.qty + qtyDelta);
              const notesChanged =
                (prevLocal.notes ?? '').trim() !== (prevServer.notes ?? '').trim();
              const discountChanged =
                prevLocal.discountPaise !== (prevServer.discount_paise ?? 0);
              const nextDiscount = discountChanged ? prevLocal.discountPaise : hLine.discountPaise;
              const unitPaise = computeLineUnitTotalPaise(hLine);

              mergedLines.push({
                ...hLine,
                localId: prevLocal.localId,
                qty: nextQty,
                notes: notesChanged && hLine.kotPrintedQty === 0 ? prevLocal.notes : hLine.notes,
                discountPaise: Math.min(nextDiscount, unitPaise * nextQty),
              });
            } else {
              mergedLines.push(hLine);
            }
          }

          // Reconcile unsaved qty/discount/delete deltas from source lines absorbed into target order lines
          if (prevActive.id === fromOrderId && updated.id !== fromOrderId) {
            const updatedIds = new Set(hydratedServerLines.map((l) => l.orderItemId));
            for (const prevServer of previousServerById.values()) {
              if (updatedIds.has(prevServer.id)) continue;
              const prevLocal = localByOrderItemId.get(prevServer.id);
              if (!prevLocal && prevServer.kot_printed_qty > 0) continue;
              const delta = prevLocal ? prevLocal.qty - prevServer.qty : -prevServer.qty;
              const discountDelta = prevLocal
                ? prevLocal.discountPaise - (prevServer.discount_paise ?? 0)
                : -(prevServer.discount_paise ?? 0);
              if (delta === 0 && discountDelta === 0) continue;

              const targetBaseSig = buildBillingLineSignature(
                prevServer.menu_item_id,
                prevServer.variant_id,
                prevServer.notes,
                (prevServer.addons ?? []).map((a) => ({
                  addonId: a.addon_id,
                  name: a.addon_name_snapshot,
                  pricePaise: a.price_paise,
                  qtyPerItem: a.qty_per_item,
                })),
                0,
              );
              let matchIdx = mergedLines.findIndex(
                (l) =>
                  buildBillingLineSignature(l.menuItemId, l.variantId, l.notes, l.addons, 0) ===
                    targetBaseSig &&
                  l.qty >= prevServer.qty &&
                  l.discountPaise >= (prevServer.discount_paise ?? 0),
              );
              if (matchIdx < 0) {
                matchIdx = mergedLines.findIndex(
                  (l) =>
                    buildBillingLineSignature(l.menuItemId, l.variantId, l.notes, l.addons, 0) ===
                    targetBaseSig,
                );
              }

              if (matchIdx >= 0) {
                const targetLine = mergedLines[matchIdx];
                const nextQty = Math.max(targetLine.kotPrintedQty, targetLine.qty + delta);
                if (nextQty <= 0) {
                  mergedLines.splice(matchIdx, 1);
                } else {
                  const unitPaise = computeLineUnitTotalPaise(targetLine);
                  const nextDiscount = Math.max(
                    0,
                    Math.min(targetLine.discountPaise + discountDelta, unitPaise * nextQty),
                  );
                  mergedLines[matchIdx] = {
                    ...targetLine,
                    qty: nextQty,
                    discountPaise: nextDiscount,
                  };
                }
              } else if (prevLocal && delta > 0) {
                mergedLines.push({
                  ...prevLocal,
                  localId: createLocalId(),
                  orderItemId: undefined,
                  kotPrintedQty: 0,
                  qty: delta,
                  discountPaise: Math.min(
                    Math.max(0, discountDelta),
                    computeLineUnitTotalPaise(prevLocal) * delta,
                  ),
                });
              }
            }
          }

          bumpCartVersion();
          setActiveOpenOrder(updated);
          setSelectedTable(updated.table_number);
          setCart([...mergedLines, ...unsavedNewLines]);
        }
      }

      onStatusMessage(`Moved/Merged tab to ${targetTable}`);
      try {
        await onRefreshOpenOrders();
      } catch {
        // Non-blocking: move/merge state already applied
      }
    } catch (err) {
      const friendly = humanizePosError(err, 'Failed to move or merge table');
      setErrorBanner(friendly);
      throw new Error(friendly);
    } finally {
      movingRef.current = false;
      setMovingOrder(false);
    }
  }

  async function handlePrintProforma(orderId: number) {
    setErrorBanner(null);
    try {
      const results = await window.posApi.printProforma(orderId);
      onPrintResults(results);
      onStatusMessage('Proforma draft bill queued');
    } catch (err) {
      const friendly = humanizePosError(err, 'Failed to print proforma bill');
      setErrorBanner(friendly);
      throw new Error(friendly);
    }
  }

  // Global keyboard shortcuts (F2 Search, F4 Hold, F8 Confirm Order, Alt+1..4 Channels, ? Shortcuts, Esc local modals)
  const shortcutStateRef = useRef({
    externalModalOpen,
    anyModalOpen,
    heldPopoverOpen,
    splitTargetLine,
    holdingOrder,
    movingOrder,
    channel,
    openCheckoutModal,
    openTableModal,
    handleHoldOpenOrder,
    switchChannel,
    onOpenShortcuts,
  });
  shortcutStateRef.current = {
    externalModalOpen,
    anyModalOpen,
    heldPopoverOpen,
    splitTargetLine,
    holdingOrder,
    movingOrder,
    channel,
    openCheckoutModal,
    openTableModal,
    handleHoldOpenOrder,
    switchChannel,
    onOpenShortcuts,
  };

  useEffect(() => {
    if (!isActiveTab) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const s = shortcutStateRef.current;

      if (e.key === 'Escape') {
        // Never intercept Esc for external modals, OwnerPinModal, CheckoutModal, TableGridModal, or VariantAddonModal
        // (each manages its own Esc with async submission/verification guards)
        if (s.externalModalOpen) return;
        if (s.splitTargetLine) {
          e.preventDefault();
          setSplitTargetLine(null);
          return;
        }
        if (!s.anyModalOpen && s.heldPopoverOpen) {
          e.preventDefault();
          e.stopPropagation();
          setShowHeldPopover(false);
        }
        return;
      }

      if (
        s.anyModalOpen ||
        s.heldPopoverOpen ||
        s.holdingOrder ||
        s.movingOrder ||
        holdingRef.current ||
        movingRef.current
      ) {
        return;
      }

      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        if (s.channel === 'DINE_IN' || s.channel === 'TAKEAWAY') {
          void s.handleHoldOpenOrder();
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        s.openCheckoutModal();
      } else if (
        e.key === '?' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isTypingTarget(e.target)
      ) {
        e.preventDefault();
        s.onOpenShortcuts?.();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === '1') {
          e.preventDefault();
          s.switchChannel('DINE_IN');
        } else if (e.key === '2') {
          e.preventDefault();
          s.switchChannel('TAKEAWAY');
        } else if (e.key === '3') {
          e.preventDefault();
          s.switchChannel('SWIGGY');
        } else if (e.key === '4') {
          e.preventDefault();
          s.switchChannel('ZOMATO');
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isActiveTab]);

  const channelLabel = CHANNEL_PILLS.find((c) => c.channel === channel)?.label ?? channel;
  const showSubHeader =
    channel === 'DINE_IN' ||
    isAggregator ||
    (channel === 'TAKEAWAY' && takeawayHeldOrders.length > 0) ||
    activeOpenOrder !== null ||
    cart.length > 0;
  const canConfirmOrder =
    cart.length > 0 && !holdingOrder && (!isAggregator || isValidRiderCode);

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 h-full lg:h-[calc(100vh-48px)] overflow-hidden bg-[#FBF6EE] text-[#2B1E16]">
      {/* Left Column (64%): Menu Catalog Pane */}
      <div className="w-full lg:w-[64%] flex-1 lg:flex-none flex flex-col min-h-0 overflow-hidden">
        <MenuCatalogPane
          items={catalog.items}
          categories={catalog.categories}
          channel={channel}
          isLoading={isLoading}
          isActiveTab={isActiveTab}
          externalModalOpen={anyModalOpen || heldPopoverOpen}
          searchInputRef={searchInputRef}
          searchClearNonce={searchClearNonce}
          onAddItem={handleMenuItemClick}
          onOpenSettings={onOpenSettings}
        />
      </div>

      {/* Right Column (36%): Live Cart & Order Controls */}
      <aside
        data-testid="cart-panel"
        className="w-full lg:w-[36%] max-h-[48vh] lg:max-h-none flex flex-col min-h-0 bg-[#FFFFFF] border-t lg:border-t-0 lg:border-l border-[#E3D7C5] shrink-0"
      >
        {/* 44px Channel Pills Bar */}
        <div className="h-[44px] shrink-0 px-3 border-b border-[#E3D7C5] bg-[#FFFFFF] flex items-center">
          <div
            className="w-full grid grid-cols-4 gap-1.5"
            role="group"
            aria-label="Order channels"
          >
            {CHANNEL_PILLS.map((pill) => {
              const active = channel === pill.channel;
              const isDineIn = pill.channel === 'DINE_IN';
              const compactBadge = isDineIn && dineInOpenCount >= 10;
              return (
                <button
                  key={pill.channel}
                  type="button"
                  data-testid={active && channel === 'TAKEAWAY' ? 'active-channel' : undefined}
                  aria-pressed={active}
                  disabled={holdingOrder}
                  onClick={() => {
                    if (isDineIn) {
                      switchChannel('DINE_IN', true);
                    } else {
                      switchChannel(pill.channel);
                    }
                  }}
                  className={`h-8 rounded-full text-xs font-bold transition-all duration-150 inline-flex items-center justify-center disabled:opacity-50 ${
                    compactBadge ? 'px-1.5 gap-1' : 'px-2 gap-1.5'
                  } ${
                    active
                      ? 'bg-[#D98A1F] text-[#2B1E16] shadow-[0_2px_6px_rgba(217,138,31,0.28)]'
                      : 'bg-[#F3EADA] text-[#6E5A4B] border border-[#E3D7C5] hover:text-[#2B1E16] hover:bg-[#E3D7C5]/50'
                  }`}
                >
                  <span className="truncate">{pill.label}</span>
                  {isDineIn && dineInOpenCount > 0 && (
                    <span
                      aria-label={`${dineInOpenCount} running ${dineInOpenCount === 1 ? 'table' : 'tables'}`}
                      className={`shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums leading-tight ${
                        active
                          ? 'bg-[#FFFFFF] text-[#2B1E16]'
                          : 'bg-[#D98A1F] text-[#2B1E16]'
                      }`}
                    >
                      {dineInOpenCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Context Sub-Header (Table Badge / Held Takeaway / Aggregator Tag / Clear) */}
        {showSubHeader && (
        <div className="relative shrink-0 px-3 py-2 border-b border-[#E3D7C5] bg-[#FBF6EE] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {channel === 'DINE_IN' ? (
              <button
                type="button"
                data-testid="active-channel"
                disabled={holdingOrder}
                onClick={() => openTableModal('SELECT')}
                className="px-2.5 py-1 rounded-full border border-[#D98A1F]/60 bg-[#D98A1F]/15 hover:bg-[#D98A1F]/25 disabled:opacity-50 text-xs font-bold text-[#2B1E16] inline-flex items-center gap-1.5"
              >
                <Grid3X3 className="w-3.5 h-3.5 text-[#D98A1F]" />
                <span>
                  {selectedTable ? `Dine-In • ${selectedTable}` : 'Dine-In • Select Table'}
                </span>
              </button>
            ) : isAggregator ? (
              <span
                data-testid="active-channel"
                className="px-2.5 py-1 rounded-full border border-[#E3D7C5] bg-[#F3EADA] text-xs font-bold text-[#2B1E16]"
              >
                {channelLabel}
              </span>
            ) : null}

            {channel === 'TAKEAWAY' && takeawayHeldOrders.length > 0 && (
              <button
                type="button"
                disabled={holdingOrder}
                onClick={() => setShowHeldPopover((v) => !v)}
                aria-expanded={heldPopoverOpen}
                className={`${heldPopoverOpen ? 'relative z-40 ' : ''}px-2.5 py-1 rounded-full border border-[#D98A1F] bg-[#D98A1F]/15 hover:bg-[#D98A1F]/25 disabled:opacity-50 text-xs font-bold text-[#2B1E16] tabular-nums`}
              >
                Held ({takeawayHeldOrders.length})
              </button>
            )}

            {isAggregator && (
              <span className="px-2 py-0.5 rounded-full bg-[#2E7D4F]/12 border border-[#2E7D4F]/30 text-[11px] font-bold text-[#2E7D4F]">
                0% GST (Sec 9(5))
              </span>
            )}

            {activeOpenOrder && (
              <span className="text-[11px] font-semibold text-[#6E5A4B] tabular-nums truncate">
                {activeOpenOrder.daily_token
                  ? `Token #${activeOpenOrder.daily_token}`
                  : `Order #${activeOpenOrder.id}`}
              </span>
            )}
          </div>

          {(cart.length > 0 || activeOpenOrder !== null || (channel === 'DINE_IN' && selectedTable !== null)) && (
            <button
              type="button"
              disabled={holdingOrder}
              onClick={() => {
                if (activeOpenOrder !== null) {
                  searchInputRef.current?.blur();
                  const activeLabel =
                    activeOpenOrder.table_number ??
                    (activeOpenOrder.daily_token
                      ? `Token #${activeOpenOrder.daily_token}`
                      : `Order #${activeOpenOrder.id}`);
                  setPendingConfirm({
                    title: `Unload ${activeLabel} from screen?`,
                    message: activeOrderUnsavedEdits
                      ? `Clear the billing screen and discard unsaved edits? Your saved items remain open on ${activeLabel}.`
                      : `Clear the billing screen? Your held items remain safely open on ${activeLabel}.`,
                    confirmLabel: 'Unload Screen',
                    cancelLabel: 'Keep Working',
                    danger: false,
                    onConfirm: clearOrderState,
                  });
                  return;
                }
                if (cart.length > 0) {
                  searchInputRef.current?.blur();
                  setPendingConfirm({
                    title: 'Clear current bill?',
                    message: 'Clear all items from the current bill?',
                    confirmLabel: 'Clear Bill',
                    cancelLabel: 'Keep Items',
                    danger: true,
                    onConfirm: clearOrderState,
                  });
                  return;
                }
                clearOrderState();
              }}
              className="text-xs font-semibold text-[#6E5A4B] hover:text-[#C62828] disabled:opacity-40 shrink-0"
            >
              Clear
            </button>
          )}

          {/* Held Takeaway Popover */}
          {channel === 'TAKEAWAY' && showHeldPopover && takeawayHeldOrders.length > 0 && (
            <>
              <div
                aria-hidden="true"
                className="fixed inset-0 z-30"
                onClick={() => setShowHeldPopover(false)}
              />
              <div
                role="dialog"
                aria-label="Held Takeaway Orders"
                className="absolute left-3 right-3 top-full mt-1.5 z-40 rounded-[12px] border border-[#E3D7C5] bg-[#FFFFFF] shadow-[0_10px_28px_rgba(43,30,22,0.16)] p-2.5 space-y-1.5 max-h-64 overflow-y-auto"
              >
                <div className="flex items-center justify-between px-1 pb-1 border-b border-[#E3D7C5]">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B]">
                    Held Takeaway Orders ({takeawayHeldOrders.length})
                  </span>
                  <button
                    type="button"
                    aria-label="Close held orders"
                    onClick={() => setShowHeldPopover(false)}
                    className="text-[#6E5A4B] hover:text-[#2B1E16] p-0.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {takeawayHeldOrders.map((held) => {
                  const count = held.items.reduce((sum, item) => sum + item.qty, 0);
                  const elapsed = formatElapsedCompact(held.created_at);
                  return (
                    <button
                      key={held.id}
                      type="button"
                      onClick={() => {
                        if (handleSelectTableOrHeld('TAKEAWAY', held)) {
                          setShowHeldPopover(false);
                        }
                      }}
                      className="w-full rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] hover:border-[#D98A1F] px-3 py-2 text-left flex items-center justify-between gap-2 transition"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[#2B1E16] tabular-nums">
                          {held.daily_token ? `Token #${held.daily_token}` : `Held #${held.id}`}
                        </div>
                        <div className="text-[11px] text-[#6E5A4B] tabular-nums flex items-center gap-1.5">
                          <span>
                            {count} {count === 1 ? 'item' : 'items'}
                          </span>
                          {elapsed && (
                            <span className="inline-flex items-center gap-0.5">
                              <Clock className="w-3 h-3" />
                              {elapsed}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="text-xs font-bold text-[#2B1E16] tabular-nums shrink-0">
                        {formatCurrency(held.total_paise, UI_CURRENCY)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        )}

        {/* Swiggy / Zomato Pickup Code & Packaging Bar */}
        {isAggregator && (
          <div className="shrink-0 px-3 py-2.5 border-b border-[#E3D7C5] bg-[#F3EADA]/65 grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="agg-rider-code"
                className="flex items-center justify-between gap-1 text-[11px] font-bold text-[#2B1E16] mb-1"
              >
                <span>4-Digit Pickup Code</span>
                {cart.length > 0 && !isValidRiderCode && (
                  <span
                    className={`text-[10px] font-semibold ${
                      riderCode ? 'text-[#C62828]' : 'text-[#9A5B0A]'
                    }`}
                  >
                    (4 digits)
                  </span>
                )}
              </label>
              <input
                id="agg-rider-code"
                type="text"
                inputMode="numeric"
                value={riderCode}
                onChange={(e) => setRiderCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="e.g. 4829"
                className={`w-full rounded-[8px] border bg-[#FFFFFF] px-2.5 py-1.5 text-sm font-bold tracking-widest tabular-nums text-[#2B1E16] placeholder:font-normal placeholder:tracking-normal placeholder:text-[#6E5A4B]/60 focus:outline-none ${
                  riderCode && !isValidRiderCode
                    ? 'border-[#C62828]'
                    : cart.length > 0 && !isValidRiderCode
                      ? 'border-[#D98A1F] focus:border-[#D98A1F]'
                      : 'border-[#E3D7C5] focus:border-[#D98A1F]'
                }`}
              />
            </div>
            <div>
              <label
                htmlFor="agg-packaging"
                className="block text-[11px] font-bold text-[#6E5A4B] mb-1"
              >
                Packaging ({UI_CURRENCY})
              </label>
              <input
                id="agg-packaging"
                type="text"
                inputMode="decimal"
                value={aggregatorPackagingRupees}
                onChange={(e) => setAggregatorPackagingRupees(sanitizeDecimalRupees(e.target.value))}
                onBlur={() =>
                  setAggregatorPackagingRupees((prev) => normalizeDecimalRupeesOnBlur(prev))
                }
                className="w-full rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-1.5 text-sm font-semibold tabular-nums text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
              />
            </div>
          </div>
        )}

        {/* Cart Items List */}
        <div className="flex-1 overflow-y-auto px-3 py-2 divide-y divide-[#E3D7C5]/80">
          {cart.length === 0 ? (
            <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center text-[#6E5A4B] px-4">
              <p className="text-xs font-semibold text-[#2B1E16]">No items in cart yet</p>
              <p className="text-[11px] text-[#6E5A4B] mt-1">
                Tap menu tiles on the left or search by name / short code.
              </p>
            </div>
          ) : (
            cart.map((line) => {
              const unitPaise = computeLineUnitTotalPaise(line);
              const grossLinePaise = unitPaise * line.qty;
              const netLinePaise = Math.max(0, grossLinePaise - (line.discountPaise ?? 0));
              const itemDef = itemById.get(line.menuItemId);
              const lineSellable = isCartLineSellable(line, itemById);

              return (
                <div
                  key={line.localId}
                  className="py-2 flex items-center justify-between gap-2"
                >
                  {/* Item Name + Subtle Subtitle */}
                  <button
                    type="button"
                    disabled={holdingOrder || !itemDef}
                    onClick={() => {
                      if (!itemDef || holdingOrder) return;
                      searchInputRef.current?.blur();
                      setVariantModalState({
                        item: itemDef,
                        editingLocalId: line.localId,
                        initialVariantId: line.variantId,
                        initialAddons: line.addons,
                        initialNotes: line.notes,
                        initialQty: line.qty,
                        initialDiscountPaise: line.discountPaise,
                        kotPrintedQty: line.kotPrintedQty,
                      });
                    }}
                    className="min-w-0 flex-1 text-left rounded-[4px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A1F] disabled:cursor-default group"
                  >
                    <div className="text-[13px] font-semibold text-[#2B1E16] truncate group-hover:text-[#B83B2A] transition-colors">
                      {line.itemName}
                    </div>
                    {(line.addons.length > 0 ||
                      line.notes ||
                      line.discountPaise > 0 ||
                      line.kotPrintedQty > 0) && (
                      <div className="text-[11px] text-[#6E5A4B] leading-tight mt-0.5 space-y-0.5">
                        {line.addons.length > 0 && (
                          <div className="truncate">
                            + {line.addons.map((a) => a.name).join(', ')}
                          </div>
                        )}
                        {line.notes && (
                          <div className="truncate text-[#9A5B0A]">Note: {line.notes}</div>
                        )}
                        <div className="flex items-center gap-2 tabular-nums">
                          {line.discountPaise > 0 && (
                            <span className="font-semibold text-[#2E7D4F]">
                              Disc -{formatCurrency(line.discountPaise, UI_CURRENCY)}
                            </span>
                          )}
                          {line.kotPrintedQty > 0 && (
                            <span className="text-[10px] font-semibold text-[#6E5A4B]">
                              KOT ×{line.kotPrintedQty}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </button>

                  {/* - Qty + Stepper */}
                  <div className="shrink-0 flex items-center gap-1">
                    <button
                      type="button"
                      disabled={holdingOrder}
                      aria-label={`Decrease quantity of ${line.itemName}`}
                      onClick={() => updateLineQty(line, -1)}
                      className="w-7 h-7 rounded-[6px] border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] disabled:opacity-45 text-[#2B1E16] font-bold text-xs flex items-center justify-center"
                    >
                      -
                    </button>
                    <span className="w-6 text-center text-xs font-bold text-[#2B1E16] tabular-nums">
                      {line.qty}
                    </span>
                    <button
                      type="button"
                      disabled={holdingOrder || !lineSellable}
                      aria-label={
                        lineSellable
                          ? `Increase quantity of ${line.itemName}`
                          : `${line.itemName} is sold out or unavailable`
                      }
                      title={
                        lineSellable
                          ? `Increase quantity of ${line.itemName}`
                          : 'Item or variant is sold out / unavailable'
                      }
                      onClick={() => updateLineQty(line, 1)}
                      className="w-7 h-7 rounded-[6px] border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] disabled:opacity-45 disabled:cursor-not-allowed text-[#2B1E16] font-bold text-xs flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A1F]"
                    >
                      +
                    </button>
                  </div>

                  {/* Line Total + Pencil */}
                  <div className="shrink-0 flex items-center gap-1">
                    <span className="min-w-[60px] text-right text-[13px] font-bold text-[#2B1E16] tabular-nums">
                      {formatCurrency(netLinePaise, UI_CURRENCY)}
                    </span>
                    <button
                      type="button"
                      disabled={holdingOrder || !itemDef}
                      aria-label={`Customize ${line.itemName}`}
                      onClick={() => {
                        if (!itemDef || holdingOrder) return;
                        searchInputRef.current?.blur();
                        setVariantModalState({
                          item: itemDef,
                          editingLocalId: line.localId,
                          initialVariantId: line.variantId,
                          initialAddons: line.addons,
                          initialNotes: line.notes,
                          initialQty: line.qty,
                          initialDiscountPaise: line.discountPaise,
                          kotPrintedQty: line.kotPrintedQty,
                        });
                      }}
                      className="w-7 h-7 rounded-[6px] text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] disabled:opacity-40 flex items-center justify-center"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {errorBanner && (
          <div
            role="alert"
            className="mx-3 mb-2 rounded-[8px] bg-[#C62828]/10 border border-[#C62828]/35 px-3 py-1.5 text-xs font-medium text-[#C62828]"
          >
            {errorBanner}
          </div>
        )}

        {/* Totals Summary Block & Smart Bottom Action Bar */}
        <div className="shrink-0 border-t border-[#E3D7C5] bg-[#FBF6EE] px-3 pt-2.5 pb-2.5 space-y-2">
          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-[#6E5A4B]">
              <span>Subtotal</span>
              <span className="tabular-nums font-medium text-[#2B1E16]">
                {formatCurrency(subtotalPaise, UI_CURRENCY)}
              </span>
            </div>

            {packagingPaise > 0 && (
              <div className="flex justify-between text-[#6E5A4B]">
                <span>Packaging</span>
                <span className="tabular-nums font-medium text-[#2B1E16]">
                  {formatCurrency(packagingPaise, UI_CURRENCY)}
                </span>
              </div>
            )}

            {totalDiscountPaise > 0 && (
              <div className="flex justify-between text-[#2E7D4F] font-semibold">
                <span>Discount</span>
                <span className="tabular-nums">
                  -{formatCurrency(totalDiscountPaise, UI_CURRENCY)}
                </span>
              </div>
            )}

            {!isAggregator ? (
              settings.gst_enabled ? (
                <div className="flex justify-between text-[#6E5A4B]">
                  <span>CGST (2.5%) + SGST (2.5%)</span>
                  <span className="tabular-nums">
                    {formatCurrency(totals.cgstPaise, UI_CURRENCY)} +{' '}
                    {formatCurrency(totals.sgstPaise, UI_CURRENCY)}
                  </span>
                </div>
              ) : null
            ) : (
              <div className="flex justify-between text-[#2E7D4F] font-medium">
                <span>GST</span>
                <span className="tabular-nums">
                  {formatCurrency(0, UI_CURRENCY)} Sec 9(5)
                </span>
              </div>
            )}

            <div className="flex justify-between text-[#6E5A4B]">
              <span>Round-Off</span>
              <span className="tabular-nums">{formatSignedRoundOff(totals.roundOffPaise)}</span>
            </div>

            <div className="flex items-baseline justify-between pt-1.5 border-t border-[#E3D7C5]">
              <span className="text-sm font-bold text-[#2B1E16]">Grand Total</span>
              <span className="text-[20px] leading-tight font-bold text-[#2B1E16] tabular-nums">
                {formatCurrency(totals.totalPaise, UI_CURRENCY)}
              </span>
            </div>
          </div>

          {/* 52px Smart Bottom Action Bar (No shortcut badges!) */}
          <div className="h-[52px] flex items-center gap-2 pt-1">
            {!isAggregator && (
              <button
                type="button"
                disabled={cart.length === 0 || holdingOrder}
                onClick={() => void handleHoldOpenOrder()}
                className="flex-1 h-[42px] px-3 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-bold text-[#2B1E16] transition"
              >
                {holdingOrder ? 'Saving...' : 'Hold'}
              </button>
            )}

            <button
              type="button"
              disabled={!canConfirmOrder}
              onClick={openCheckoutModal}
              className={`h-[42px] px-4 rounded-[8px] bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-45 disabled:cursor-not-allowed text-sm font-bold text-[#FFFFFF] transition ${
                isAggregator ? 'w-full' : 'flex-[1.4]'
              }`}
            >
              Confirm Order
            </button>
          </div>
        </div>
      </aside>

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
          initialDiscountPaise={variantModalState.initialDiscountPaise}
          kotPrintedQty={variantModalState.kotPrintedQty}
          isEditing={Boolean(variantModalState.editingLocalId)}
          confirmLabel={variantModalState.editingLocalId ? 'Update Line' : 'Add to Order'}
          onCancel={() => setVariantModalState(null)}
          onRemoveLine={
            variantModalState.editingLocalId
              ? () => {
                  const target = cart.find(
                    (l) => l.localId === variantModalState.editingLocalId,
                  );
                  setVariantModalState(null);
                  if (!target) return;
                  updateLineQty(target, -target.qty);
                }
              : undefined
          }
          onSplitLine={
            variantModalState.editingLocalId
              ? () => {
                  const target = cart.find(
                    (l) => l.localId === variantModalState.editingLocalId,
                  );
                  setVariantModalState(null);
                  if (!target) return;
                  openSplitDialogForLine(target);
                }
              : undefined
          }
          onConfirm={({ variant, addons, notes, qty, discountPaise }) => {
            const item = variantModalState.item;
            const basePrice = variant
              ? getChannelPricePaise(variant, channel)
              : getChannelPricePaise(item, channel);
            const itemName = variant ? `${item.name} (${variant.name})` : item.name;
            const nextVariantId = variant?.id ?? null;

            bumpCartVersion();
            if (variantModalState.editingLocalId) {
              setCart((prev) =>
                prev.map((l) => {
                  if (l.localId !== variantModalState.editingLocalId) return l;

                  if (l.kotPrintedQty > 0) {
                    const nextQty = Math.max(l.kotPrintedQty, qty);
                    const unitPaise = computeLineUnitTotalPaise(l);
                    return {
                      ...l,
                      qty: nextQty,
                      discountPaise: Math.min(discountPaise, unitPaise * nextQty),
                    };
                  }

                  const prevAddonSig = buildAddonSignature(l.addons);
                  const nextAddonSig = buildAddonSignature(addons);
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
                    discountPaise,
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
                discountPaise,
              });
              setSearchClearNonce((n) => n + 1);
            }
            setVariantModalState(null);
          }}
        />
      )}

      {splitTargetLine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-[1px] p-4">
          <div
            ref={splitDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Split Line Kitchen Notes"
            className="w-full max-w-md rounded-[12px] border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_12px_36px_rgba(43,30,22,0.16)] space-y-3 text-[#2B1E16] focus:outline-none"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-[#2B1E16]">
                  Split Line — Kitchen Note
                </h3>
                <p className="text-xs text-[#6E5A4B] mt-0.5">
                  {splitTargetLine.qty > 1 &&
                  splitTargetLine.qty > splitTargetLine.kotPrintedQty
                    ? `Moves 1 × ${splitTargetLine.itemName} to a separate line with its own note.`
                    : `Adds a separate 1 × ${splitTargetLine.itemName} line with its own note.`}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close split dialog"
                onClick={() => setSplitTargetLine(null)}
                className="text-[#6E5A4B] hover:text-[#2B1E16] p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_KITCHEN_NOTES.map((chip) => {
                const active = splitNoteDraft
                  .split(',')
                  .some((p) => p.trim().toLowerCase() === chip.toLowerCase());
                return (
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
                          return parts
                            .filter((p) => p.toLowerCase() !== chip.toLowerCase())
                            .join(', ');
                        }
                        return [...parts, chip].join(', ');
                      })
                    }
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                      active
                        ? 'border-[#D98A1F] bg-[#D98A1F]/18 text-[#2B1E16]'
                        : 'border-[#E3D7C5] bg-[#F3EADA] text-[#6E5A4B] hover:text-[#2B1E16]'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = splitNoteDraft.trim() || null;
                const source = splitTargetLine;
                const canDecrementSource =
                  source.qty > 1 && source.qty > source.kotPrintedQty;
                const clonedLine: BillingCartLine = {
                  ...source,
                  localId: createLocalId(),
                  orderItemId: undefined,
                  kotPrintedQty: 0,
                  qty: 1,
                  discountPaise: 0,
                  notes: trimmed,
                };
                bumpCartVersion();
                setCart((prev) => {
                  const idx = prev.findIndex((l) => l.localId === source.localId);
                  if (idx < 0) return [...prev, clonedLine];
                  const next = [...prev];
                  if (canDecrementSource) {
                    const updatedQty = next[idx].qty - 1;
                    const unitPaise = computeLineUnitTotalPaise(next[idx]);
                    next[idx] = {
                      ...next[idx],
                      qty: updatedQty,
                      discountPaise: Math.min(next[idx].discountPaise, unitPaise * updatedQty),
                    };
                  }
                  next.splice(idx + 1, 0, clonedLine);
                  return next;
                });
                setSplitTargetLine(null);
              }}
              className="space-y-3"
            >
              <input
                type="text"
                aria-label="Split line note"
                value={splitNoteDraft}
                onChange={(e) => setSplitNoteDraft(e.target.value)}
                placeholder="Enter kitchen note..."
                className="w-full rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSplitTargetLine(null)}
                  className="px-3.5 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-[8px] bg-[#B83B2A] hover:bg-[#9A2F20] text-xs font-bold text-[#FFFFFF]"
                >
                  Apply
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showTableModal && (
        <TableGridModal
          openOrders={openOrders}
          selectedTable={selectedTable}
          activeOpenOrder={activeOpenOrder}
          activeOrderHasUnsavedEdits={activeOrderUnsavedEdits}
          intent={tableModalIntent ?? 'SELECT'}
          currencySymbol={currencySymbol}
          onSelectTable={handleSelectTableOrHeld}
          onMoveOrMerge={handleMoveOrMerge}
          onPrintProforma={handlePrintProforma}
          onSaveActiveOrder={
            activeOpenOrder ? () => handleSaveActiveForProforma(activeOpenOrder.id) : undefined
          }
          onClose={() => setTableModalIntent(null)}
        />
      )}

      {showCheckoutModal && (
        <CheckoutModal
          channel={channel}
          gstEnabled={settings.gst_enabled}
          currencySymbol={currencySymbol}
          subtotalPaise={subtotalPaise}
          initialPackagingPaise={packagingPaise}
          initialDiscountPaise={orderLevelDiscountPaise}
          lineDiscountPaise={lineDiscountPaise}
          existingDiscountApproved={discountIsPreApproved}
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

      {pendingOwnerApproval && (
        <OwnerPinModal
          title={
            pendingOwnerApproval.kind === 'PROFORMA'
              ? 'Approve Discount & Print Proforma'
              : 'Approve Discount to Hold Order'
          }
          description={
            pendingOwnerApproval.kind === 'PROFORMA'
              ? `Enter Owner PIN to authorize the ${formatCurrency(totalDiscountPaise, UI_CURRENCY)} discount, save the tab, and print the Proforma Draft Bill.`
              : `Enter Owner PIN to authorize the ${formatCurrency(totalDiscountPaise, UI_CURRENCY)} discount on this held order.`
          }
          confirmLabel={
            pendingOwnerApproval.kind === 'PROFORMA' ? 'Approve & Print Proforma' : 'Approve & Hold'
          }
          onCancel={() => setPendingOwnerApproval(null)}
          onConfirm={async (ownerPin) => {
            const approval = pendingOwnerApproval;
            if (approval.kind === 'HOLD') {
              const saved = await executeSaveOpenOrder(ownerPin, false, true, approval.tableNumber);
              if (saved) {
                setPendingOwnerApproval(null);
              }
              return;
            }
            const saved = await executeSaveOpenOrder(ownerPin, true, true);
            if (!saved) return;
            setPendingOwnerApproval(null);
            try {
              await handlePrintProforma(approval.orderId);
            } catch {
              // errorBanner is already set by handlePrintProforma
            }
          }}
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
            let res: Awaited<ReturnType<typeof window.posApi.cancelKotItem>>;
            try {
              res = await window.posApi.cancelKotItem(
                activeOpenOrder.id,
                cancelledOrderItemId,
                cancelKotTarget.newQty,
                reason,
                ownerPin,
              );
            } catch (err) {
              throw new Error(humanizePosError(err, 'Failed to cancel KOT item.'));
            }
            onPrintResults(res.printResults);

            if (res.order.status === 'CANCELLED' || res.order.items.length === 0) {
              const unsavedNewLines = cart.filter((l) => !l.orderItemId);
              if (unsavedNewLines.length === 0) {
                clearOrderState();
                setCancelKotTarget(null);
                onStatusMessage(`Cancelled last KOT item (${reason}) — table freed`);
              } else {
                bumpCartVersion();
                setActiveOpenOrder(null);
                setCart(unsavedNewLines);
                setErrorBanner(null);
                setCancelKotTarget(null);
                onStatusMessage(`Cancelled last KOT item (${reason}) — unsaved items kept in cart`);
              }
            } else {
              const updatedServerLine = res.order.items.find(
                (item) => item.id === cancelledOrderItemId,
              );
              bumpCartVersion();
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
                  l.orderItemId === cancelledOrderItemId
                    ? { ...hydrated, localId: l.localId }
                    : l,
                );
              });
              setCancelKotTarget(null);
              onStatusMessage(`Cancelled KOT item (${reason})`);
            }

            try {
              await onRefreshOpenOrders();
            } catch {
              // Non-blocking: cart and activeOpenOrder already reflect res.order
            }
          }}
        />
      )}

      <ConfirmModal
        isOpen={Boolean(pendingConfirm)}
        title={pendingConfirm?.title ?? ''}
        message={pendingConfirm?.message ?? ''}
        confirmLabel={pendingConfirm?.confirmLabel ?? 'Confirm'}
        cancelLabel={pendingConfirm?.cancelLabel}
        danger={pendingConfirm?.danger ?? true}
        onConfirm={() => {
          const run = pendingConfirm?.onConfirm;
          setPendingConfirm(null);
          run?.();
        }}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
}
