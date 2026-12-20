import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Lock,
  PackagePlus,
  PlusCircle,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  formatCurrency,
  type InventoryItem,
  type InventoryUnit,
  type StaffSession,
  type TrackingMode,
} from '@retro/shared';
import type { CatalogData, InventorySummaryDto, MenuItemWithDetails } from '../../shared/posApi';
import {
  humanizePosError,
  parseStrict4DigitPinPaste,
  useDialogFocusTrap,
} from '../utils/posUi';

function isPinError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /INVALID_OWNER_PIN|PIN_RATE_LIMITED|OWNER_PIN_REQUIRED|INVALID_PIN_FORMAT/.test(msg);
}

export interface InventoryViewProps {
  session?: StaffSession;
  ownerPin: string | null;
  onRequestOwnerPin?: () => void;
  onClearOwnerPin?: () => void;
  catalog?: CatalogData;
  onCatalogUpdated?: () => Promise<void>;
  currencySymbol: string;
  onStatusMessage: (msg: string) => void;
}

type InventoryTab = 'menu' | 'stock';
type MovementKind = 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT';

const EMPTY_CATALOG: CatalogData = { categories: [], items: [], addons: [] };

function roundQty(qty: number): number {
  return Math.round(qty * 1e6) / 1e6;
}

function formatQty(qty: number): string {
  const clean = Number(qty.toFixed(6));
  return String(Object.is(clean, -0) ? 0 : clean);
}

function itemWorthPaise(item: InventoryItem): number {
  return Math.round(Math.max(0, item.current_qty) * item.unit_cost_paise);
}

const TRACKING_MODE_LABEL: Record<TrackingMode, string> = {
  MANUAL: 'Manual Adjustment',
  AUTO_SALE: 'Auto Sale',
};

const MOVEMENT_LABEL: Record<MovementKind, string> = {
  PURCHASE: 'Purchase',
  WASTAGE: 'Wastage',
  ADJUSTMENT: 'Adjustment',
};

function getDisplayPrice(item: MenuItemWithDetails): { paise: number; hasVariants: boolean } {
  if (item.has_variants) {
    const active = item.variants.filter((v) => v.is_active);
    const pool = active.length > 0 ? active : item.variants;
    if (pool.length > 0) {
      const min = Math.min(...pool.map((v) => v.dine_in_price_paise));
      return { paise: min, hasVariants: true };
    }
  }
  return { paise: item.dine_in_price_paise, hasVariants: false };
}

export function InventoryView({
  session,
  ownerPin,
  onRequestOwnerPin,
  onClearOwnerPin,
  catalog,
  onCatalogUpdated,
  currencySymbol,
  onStatusMessage,
}: InventoryViewProps) {
  const resolvedCatalog = catalog ?? EMPTY_CATALOG;
  const [activeTab, setActiveTab] = useState<InventoryTab>(() =>
    catalog === undefined && ownerPin !== null ? 'stock' : 'menu',
  );

  // Menu Availability tab state
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCategoryFilter, setMenuCategoryFilter] = useState<string>('ALL');
  const [menuError, setMenuError] = useState<string | null>(null);
  const [togglingItemId, setTogglingItemId] = useState<number | null>(null);
  const togglingIdsRef = useRef<Set<number>>(new Set());

  // Inline stock adjustment state (Menu Availability tab when Owner unlocked)
  const [inlineAdjustItemId, setInlineAdjustItemId] = useState<number | null>(null);
  const [inlineAdjustQty, setInlineAdjustQty] = useState('');
  const [inlineAdjustSubmitting, setInlineAdjustSubmitting] = useState(false);
  const inlineAdjustLockRef = useRef(false);

  // Raw Stock & Valuation tab state
  const [stockSearch, setStockSearch] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [summary, setSummary] = useState<InventorySummaryDto>({
    items: [],
    totalStockWorthPaise: 0,
    lowStockCount: 0,
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const requestIdRef = useRef(0);

  const [movementTarget, setMovementTarget] = useState<{
    item: InventoryItem;
    type: MovementKind;
  } | null>(null);
  const [movQty, setMovQty] = useState('');
  const [movUnitCostRs, setMovUnitCostRs] = useState('');
  const [movNote, setMovNote] = useState('');
  const [movPin, setMovPin] = useState('');
  const [movError, setMovError] = useState<string | null>(null);
  const [movSubmitting, setMovSubmitting] = useState(false);
  const movSubmitLockRef = useRef(false);
  const movementDialogRef = useRef<HTMLDivElement | null>(null);
  const catalogDialogRef = useRef<HTMLDivElement | null>(null);

  const [showCatalogModal, setShowCatalogModal] = useState(false);
  useDialogFocusTrap(movementDialogRef, Boolean(movementTarget));
  useDialogFocusTrap(catalogDialogRef, showCatalogModal);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [catName, setCatName] = useState('');
  const [catUnit, setCatUnit] = useState<InventoryUnit>('pcs');
  const [catQty, setCatQty] = useState('0');
  const [catCostRs, setCatCostRs] = useState('0');
  const [catThreshold, setCatThreshold] = useState('5');
  const [catMode, setCatMode] = useState<TrackingMode>('MANUAL');
  const [catPin, setCatPin] = useState('');
  const [catError, setCatError] = useState<string | null>(null);
  const [catSubmitting, setCatSubmitting] = useState(false);
  const catSubmitLockRef = useRef(false);

  const loadSummary = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (ownerPin === null) {
      setSummary({ items: [], totalStockWorthPaise: 0, lowStockCount: 0 });
      setLoadError(null);
      setLoadingSummary(false);
      return;
    }
    setLoadingSummary(true);
    setLoadError(null);
    try {
      const data = await window.posApi.getInventorySummary(ownerPin);
      if (reqId !== requestIdRef.current) return;
      setSummary(data);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setLoadError(humanizePosError(err, 'Failed to load inventory'));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoadingSummary(false);
      }
    }
  }, [ownerPin]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    if (ownerPin === null) {
      setMovPin('');
      setCatPin('');
      setInlineAdjustItemId(null);
      setInlineAdjustQty('');
    }
  }, [ownerPin]);

  useEffect(() => {
    if (
      menuCategoryFilter !== 'ALL' &&
      !resolvedCatalog.categories.some((c) => String(c.id) === menuCategoryFilter)
    ) {
      setMenuCategoryFilter('ALL');
    }
  }, [resolvedCatalog.categories, menuCategoryFilter]);

  // Esc closes open stock modals when not submitting
  useEffect(() => {
    if (!movementTarget && !showCatalogModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (movementTarget && !movSubmitting) {
        e.preventDefault();
        setMovementTarget(null);
      } else if (showCatalogModal && !catSubmitting) {
        e.preventDefault();
        setShowCatalogModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [movementTarget, movSubmitting, showCatalogModal, catSubmitting]);

  const categoryNameById = useMemo(
    () => new Map(resolvedCatalog.categories.map((c) => [c.id, c.name])),
    [resolvedCatalog.categories],
  );

  const inventoryById = useMemo(
    () => new Map(summary.items.map((inv) => [inv.id, inv])),
    [summary.items],
  );

  const filteredMenuItems = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    const catId = menuCategoryFilter === 'ALL' ? null : Number(menuCategoryFilter);
    return resolvedCatalog.items.filter((item) => {
      if (catId !== null && item.category_id !== catId) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.short_code?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [resolvedCatalog.items, menuSearch, menuCategoryFilter]);

  const soldOutCount = useMemo(
    () => resolvedCatalog.items.filter((item) => !item.is_available).length,
    [resolvedCatalog.items],
  );

  const consistentTotalWorthPaise = useMemo(() => {
    if (summary.items.length === 0) return summary.totalStockWorthPaise;
    return Math.round(
      summary.items.reduce(
        (sum, item) => sum + Math.max(0, item.current_qty) * item.unit_cost_paise,
        0,
      ),
    );
  }, [summary.items, summary.totalStockWorthPaise]);

  const filteredStockItems = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    return summary.items.filter((item) => {
      if (lowStockOnly && item.current_qty > item.low_stock_threshold) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.unit.toLowerCase().includes(q) ||
        (TRACKING_MODE_LABEL[item.tracking_mode] ?? item.tracking_mode).toLowerCase().includes(q)
      );
    });
  }, [summary.items, stockSearch, lowStockOnly]);

  function switchToMenuTab() {
    if (activeTab === 'stock') {
      onClearOwnerPin?.();
      setMovementTarget(null);
      setShowCatalogModal(false);
      setMovPin('');
      setCatPin('');
      setInlineAdjustItemId(null);
      setInlineAdjustQty('');
    }
    setActiveTab('menu');
  }

  async function handleToggleAvailability(item: MenuItemWithDetails) {
    if (togglingIdsRef.current.has(item.id)) return;
    togglingIdsRef.current.add(item.id);
    setTogglingItemId(item.id);
    setMenuError(null);
    const nextAvailable = !item.is_available;
    try {
      const auth = session
        ? { staffId: session.staffId }
        : ownerPin !== null
          ? { ownerPin }
          : {};
      await window.posApi.toggleMenuItemAvailability(item.id, nextAvailable, auth);
      await onCatalogUpdated?.();
      onStatusMessage(
        `"${item.name}" marked ${nextAvailable ? 'In Stock' : 'Sold Out'}`,
      );
    } catch (err) {
      setMenuError(humanizePosError(err, 'Failed to update availability'));
    } finally {
      togglingIdsRef.current.delete(item.id);
      setTogglingItemId(null);
    }
  }

  async function handleInlineStockAdjust(inv: InventoryItem) {
    if (ownerPin === null || inlineAdjustSubmitting || inlineAdjustLockRef.current) return;
    setMenuError(null);
    const parsed = Number(inlineAdjustQty);
    if (inlineAdjustQty.trim() === '' || !Number.isFinite(parsed)) {
      setMenuError('Enter a valid numeric adjustment (e.g. +5 or -2).');
      return;
    }
    const rounded = roundQty(parsed);
    if (rounded === 0) {
      setMenuError('Adjustment quantity must be non-zero and at least 0.000001.');
      return;
    }

    inlineAdjustLockRef.current = true;
    setInlineAdjustSubmitting(true);
    try {
      await window.posApi.recordStockMovement({
        inventoryItemId: inv.id,
        movementType: 'ADJUSTMENT',
        qty: rounded,
        note: 'Quick adjustment from Menu Availability',
        ownerPin,
      });
      setInlineAdjustItemId(null);
      setInlineAdjustQty('');
      onStatusMessage(`Adjusted stock for ${inv.name}`);
      await loadSummary();
    } catch (err) {
      setMenuError(humanizePosError(err, 'Failed to adjust stock'));
    } finally {
      inlineAdjustLockRef.current = false;
      setInlineAdjustSubmitting(false);
    }
  }

  function openMovementModal(item: InventoryItem, type: MovementKind) {
    setMovementTarget({ item, type });
    setMovQty('');
    setMovUnitCostRs(type === 'PURCHASE' ? String(item.unit_cost_paise / 100) : '');
    setMovNote('');
    setMovPin(ownerPin ?? '');
    setMovError(null);
  }

  function openNewItemModal() {
    setEditingItem(null);
    setCatName('');
    setCatUnit('pcs');
    setCatQty('0');
    setCatCostRs('0');
    setCatThreshold('5');
    setCatMode('MANUAL');
    setCatPin(ownerPin ?? '');
    setCatError(null);
    setShowCatalogModal(true);
  }

  function openEditItemModal(item: InventoryItem) {
    setEditingItem(item);
    setCatName(item.name);
    setCatUnit(item.unit);
    setCatQty(formatQty(item.current_qty));
    setCatCostRs(String(item.unit_cost_paise / 100));
    setCatThreshold(formatQty(item.low_stock_threshold));
    setCatMode(item.tracking_mode);
    setCatPin(ownerPin ?? '');
    setCatError(null);
    setShowCatalogModal(true);
  }

  async function handleMovementSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!movementTarget || movSubmitting || movSubmitLockRef.current) return;
    setMovError(null);

    const qty = Number(movQty);
    if (movQty.trim() === '' || !Number.isFinite(qty)) {
      setMovError('Enter a valid numeric quantity.');
      return;
    }
    const rounded = roundQty(qty);
    if (
      (movementTarget.type === 'PURCHASE' || movementTarget.type === 'WASTAGE') &&
      (qty <= 0 || rounded <= 0)
    ) {
      setMovError(`${MOVEMENT_LABEL[movementTarget.type]} quantity must be at least 0.000001.`);
      return;
    }
    if (movementTarget.type === 'ADJUSTMENT' && (qty === 0 || rounded === 0)) {
      setMovError('Adjustment quantity must be non-zero (+ to add, - to deduct) and at least 0.000001.');
      return;
    }

    let unitCostPaise: number | undefined;
    if (movementTarget.type === 'PURCHASE' && movUnitCostRs.trim() !== '') {
      const parsedCost = Number(movUnitCostRs);
      if (!Number.isFinite(parsedCost) || parsedCost < 0) {
        setMovError('Unit cost must be a valid non-negative number.');
        return;
      }
      unitCostPaise = Math.round(parsedCost * 100);
    }

    const trimmedPin = movPin.trim();
    if (!trimmedPin) {
      setMovError('Owner PIN is required.');
      return;
    }
    if (trimmedPin.length !== 4) {
      setMovError('Owner PIN must be 4 digits.');
      return;
    }

    movSubmitLockRef.current = true;
    setMovSubmitting(true);
    try {
      await window.posApi.recordStockMovement({
        inventoryItemId: movementTarget.item.id,
        movementType: movementTarget.type,
        qty: rounded,
        unitCostPaise,
        note: movNote.trim() || undefined,
        ownerPin: trimmedPin,
      });
      onStatusMessage(`${MOVEMENT_LABEL[movementTarget.type]} recorded for ${movementTarget.item.name}`);
      setMovementTarget(null);
      await loadSummary();
    } catch (err) {
      setMovError(humanizePosError(err, 'Stock update failed'));
      if (isPinError(err)) {
        setMovPin('');
      }
    } finally {
      movSubmitLockRef.current = false;
      setMovSubmitting(false);
    }
  }

  async function handleCatalogSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (catSubmitting || catSubmitLockRef.current) return;
    setCatError(null);

    const trimmedName = catName.trim();
    if (!trimmedName) {
      setCatError('Item name is required.');
      return;
    }

    const duplicate = summary.items.some(
      (existing) =>
        existing.id !== editingItem?.id &&
        existing.name.trim().toLowerCase() === trimmedName.toLowerCase(),
    );
    if (duplicate) {
      setCatError(
        `An inventory item named "${trimmedName}" already exists. Edit the existing item instead.`,
      );
      return;
    }

    const costRs = Number(catCostRs);
    if (catCostRs.trim() === '' || !Number.isFinite(costRs) || costRs < 0) {
      setCatError('Unit cost must be a valid non-negative number.');
      return;
    }

    const threshold = Number(catThreshold);
    if (catThreshold.trim() === '' || !Number.isFinite(threshold) || threshold < 0) {
      setCatError('Low stock alert threshold must be a valid non-negative number.');
      return;
    }

    let initialQty: number | undefined;
    if (!editingItem) {
      const parsedQty = Number(catQty);
      if (catQty.trim() === '' || !Number.isFinite(parsedQty) || parsedQty < 0) {
        setCatError('Initial quantity must be a valid non-negative number.');
        return;
      }
      initialQty = roundQty(parsedQty);
    }

    const trimmedPin = catPin.trim();
    if (!trimmedPin) {
      setCatError('Owner PIN is required.');
      return;
    }
    if (trimmedPin.length !== 4) {
      setCatError('Owner PIN must be 4 digits.');
      return;
    }

    catSubmitLockRef.current = true;
    setCatSubmitting(true);
    try {
      await window.posApi.upsertInventoryItem({
        id: editingItem?.id,
        name: trimmedName,
        unit: catUnit,
        currentQty: initialQty,
        unitCostPaise: Math.round(costRs * 100),
        lowStockThreshold: roundQty(threshold),
        trackingMode: catMode,
        ownerPin: trimmedPin,
      });
      onStatusMessage(editingItem ? `Updated ${trimmedName}` : `Added ${trimmedName}`);
      setShowCatalogModal(false);
      await loadSummary();
    } catch (err) {
      setCatError(humanizePosError(err, 'Save failed'));
      if (isPinError(err)) {
        setCatPin('');
      }
    } finally {
      catSubmitLockRef.current = false;
      setCatSubmitting(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FBF6EE] text-[#2B1E16] p-5 gap-4 overflow-hidden">
      {/* Header & 2-Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#2B1E16]">Inventory &amp; Menu Availability</h2>
          <p className="text-xs text-[#6E5A4B]">
            Toggle Sold Out items in one click or manage raw ingredient stock and valuation.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Inventory sections"
          className="inline-flex rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-1 shadow-[0_2px_8px_rgba(43,30,22,0.06)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'menu'}
            onClick={switchToMenuTab}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              activeTab === 'menu'
                ? 'bg-[#D98A1F] text-[#FFFFFF]'
                : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
            }`}
          >
            Menu Availability ({resolvedCatalog.items.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'stock'}
            onClick={() => setActiveTab('stock')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
              activeTab === 'stock'
                ? 'bg-[#D98A1F] text-[#FFFFFF]'
                : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
            }`}
          >
            {ownerPin === null && <Lock className="w-3 h-3" />}
            Raw Stock &amp; Valuation
          </button>
        </div>
      </div>

      {/* TAB 1: Menu Availability (Cashier + Owner, no Owner PIN required) */}
      {activeTab === 'menu' && (
        <div className="flex-1 flex flex-col min-h-0 gap-3 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-1 min-w-[260px] items-center gap-2">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-[#6E5A4B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  aria-label="Search menu items"
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Search by item name or short code..."
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] pl-8 pr-3 py-2 text-xs text-[#2B1E16] placeholder:text-[#6E5A4B]/70 focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              <select
                aria-label="Filter by category"
                value={menuCategoryFilter}
                onChange={(e) => setMenuCategoryFilter(e.target.value)}
                className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-xs text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
              >
                <option value="ALL">All Categories ({resolvedCatalog.items.length})</option>
                {resolvedCatalog.categories.map((cat) => (
                  <option key={cat.id} value={String(cat.id)}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="rounded-full border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1 font-medium text-[#6E5A4B] tabular-nums">
                Showing {filteredMenuItems.length} of {resolvedCatalog.items.length}
              </span>
              {soldOutCount > 0 && (
                <span className="rounded-full border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-1 font-semibold text-[#C62828] tabular-nums">
                  {soldOutCount} Sold Out
                </span>
              )}
            </div>
          </div>

          {menuError && (
            <div
              role="alert"
              className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
            >
              {menuError}
            </div>
          )}

          <div className="flex-1 overflow-auto rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#F3EADA] border-b border-[#E3D7C5] text-[#6E5A4B] font-semibold">
                <tr>
                  <th scope="col" className="px-4 py-2.5">Category</th>
                  <th scope="col" className="px-4 py-2.5">Short Code</th>
                  <th scope="col" className="px-4 py-2.5">Item Name</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Price ({currencySymbol})</th>
                  <th scope="col" className="px-4 py-2.5">Linked Stock</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3D7C5]">
                {filteredMenuItems.map((item) => {
                  const categoryName = categoryNameById.get(item.category_id) ?? '—';
                  const price = getDisplayPrice(item);
                  const linkedInv = item.stock_item_id
                    ? inventoryById.get(item.stock_item_id)
                    : undefined;
                  const isToggling = togglingItemId === item.id;
                  const isInlineEditing = inlineAdjustItemId === item.id;

                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors ${
                        item.is_available ? 'hover:bg-[#F3EADA]/50' : 'bg-[#FBF6EE]/70'
                      }`}
                    >
                      <td className="px-4 py-2.5 text-[#6E5A4B]">{categoryName}</td>
                      <td className="px-4 py-2.5 font-mono text-[#6E5A4B] tabular-nums">
                        {item.short_code ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-[#2B1E16]">
                        <div className="flex items-center gap-2">
                          <span
                            aria-label={item.is_veg === false ? 'Non-Veg' : 'Veg'}
                            className={`inline-block w-2.5 h-2.5 rounded-full shrink-0 ${
                              item.is_veg === false ? 'bg-[#C62828]' : 'bg-[#2E7D4F]'
                            }`}
                          />
                          <span className={item.is_available ? '' : 'line-through text-[#6E5A4B]'}>
                            {item.name}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-[#2B1E16] tabular-nums">
                        {price.hasVariants ? 'From ' : ''}
                        {formatCurrency(price.paise, currencySymbol)}
                      </td>
                      <td className="px-4 py-2.5">
                        {!item.stock_item_id ? (
                          <span className="text-[#6E5A4B]">—</span>
                        ) : ownerPin !== null && linkedInv ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`tabular-nums font-medium ${
                                linkedInv.current_qty <= linkedInv.low_stock_threshold
                                  ? 'text-[#C62828]'
                                  : 'text-[#2B1E16]'
                              }`}
                            >
                              {linkedInv.name}: {formatQty(linkedInv.current_qty)} {linkedInv.unit}
                            </span>
                            {isInlineEditing ? (
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  aria-label={`Adjust stock for ${item.name}`}
                                  value={inlineAdjustQty}
                                  onChange={(e) => setInlineAdjustQty(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !inlineAdjustSubmitting) {
                                      e.preventDefault();
                                      void handleInlineStockAdjust(linkedInv);
                                    } else if (e.key === 'Escape' && !inlineAdjustSubmitting) {
                                      e.preventDefault();
                                      setInlineAdjustItemId(null);
                                      setInlineAdjustQty('');
                                    }
                                  }}
                                  placeholder="+/- qty"
                                  className="w-20 rounded border border-[#E3D7C5] bg-[#FFFFFF] px-2 py-1 text-xs text-[#2B1E16] tabular-nums"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  disabled={inlineAdjustSubmitting}
                                  onClick={() => void handleInlineStockAdjust(linkedInv)}
                                  className="px-2 py-1 rounded bg-[#B83B2A] hover:bg-[#9A2F20] text-[#FFFFFF] text-[11px] font-semibold disabled:opacity-50"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  disabled={inlineAdjustSubmitting}
                                  onClick={() => {
                                    setInlineAdjustItemId(null);
                                    setInlineAdjustQty('');
                                  }}
                                  className="px-2 py-1 rounded border border-[#E3D7C5] text-[#6E5A4B] text-[11px]"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setInlineAdjustItemId(item.id);
                                  setInlineAdjustQty('');
                                }}
                                className="px-2 py-0.5 rounded border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[11px] font-medium text-[#2B1E16]"
                              >
                                Adjust
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#6E5A4B]">
                            Linked to stock
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.is_available}
                          aria-label={`Toggle availability for ${item.name}`}
                          disabled={isToggling}
                          onClick={() => void handleToggleAvailability(item)}
                          className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                            item.is_available
                              ? 'bg-[#2E7D4F]/15 text-[#2E7D4F] border border-[#2E7D4F]/30 hover:bg-[#2E7D4F]/25'
                              : 'bg-[#C62828]/15 text-[#C62828] border border-[#C62828]/30 hover:bg-[#C62828]/25'
                          }`}
                        >
                          <span
                            className={`inline-block w-2 h-2 rounded-full ${
                              item.is_available ? 'bg-[#2E7D4F]' : 'bg-[#C62828]'
                            }`}
                          />
                          {item.is_available ? 'In Stock' : 'Sold Out'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredMenuItems.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#6E5A4B]">
                      {resolvedCatalog.items.length === 0 ? (
                        'No menu items in catalog yet.'
                      ) : (
                        <div className="flex flex-col items-center gap-2.5">
                          <span>No menu items match the current search or category filter.</span>
                          {(menuSearch.trim() || menuCategoryFilter !== 'ALL') && (
                            <button
                              type="button"
                              onClick={() => {
                                setMenuSearch('');
                                setMenuCategoryFilter('ALL');
                              }}
                              className="px-3 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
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
        </div>
      )}

      {/* TAB 2: Raw Stock & Valuation (Owner PIN gated) */}
      {activeTab === 'stock' && ownerPin === null && (
        <div className="flex-1 flex items-center justify-center">
          <div className="w-full max-w-md rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-6 text-center shadow-[0_2px_8px_rgba(43,30,22,0.08)] space-y-4">
            <div className="w-11 h-11 mx-auto rounded-lg bg-[#D98A1F]/15 text-[#D98A1F] flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[#2B1E16]">Owner Authorization Required</h3>
              <p className="text-xs text-[#6E5A4B]">
                Raw ingredient stock counts, unit costs, and total stock valuation are restricted to
                the Owner. Cashiers can toggle Sold Out items on the Menu Availability tab.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={switchToMenuTab}
                className="px-4 py-2.5 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
              >
                Back to Menu Availability
              </button>
              <button
                type="button"
                onClick={() => onRequestOwnerPin?.()}
                className="px-4 py-2.5 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] text-xs font-bold text-[#FFFFFF]"
              >
                Unlock with Owner PIN
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'stock' && ownerPin !== null && (
        <div className="flex-1 flex flex-col min-h-0 gap-4 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-4 py-2 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
                <div className="text-[11px] font-medium text-[#6E5A4B]">Total Stock Worth</div>
                <div className="text-base font-bold text-[#2E7D4F] tabular-nums">
                  {formatCurrency(consistentTotalWorthPaise, currencySymbol)}
                </div>
              </div>

              <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-4 py-2 shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
                <div className="text-[11px] font-medium text-[#6E5A4B]">Low Stock Items</div>
                <div
                  className={`text-base font-bold tabular-nums ${
                    summary.lowStockCount > 0 ? 'text-[#C62828]' : 'text-[#2B1E16]'
                  }`}
                >
                  {summary.lowStockCount}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={openNewItemModal}
              className="px-3.5 py-2.5 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
            >
              <PlusCircle className="w-4 h-4" /> Add Stock Item
            </button>
          </div>

          {summary.lowStockCount > 0 && (
            <button
              type="button"
              onClick={() => setLowStockOnly((prev) => !prev)}
              className={`w-full rounded-lg border px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-2 transition-colors ${
                lowStockOnly
                  ? 'border-[#C62828]/50 bg-[#C62828]/15 text-[#C62828]'
                  : 'border-[#D98A1F]/40 bg-[#D98A1F]/10 hover:bg-[#D98A1F]/15 text-[#2B1E16]'
              }`}
            >
              <span className="inline-flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-[#C62828] shrink-0" />
                {summary.lowStockCount} {summary.lowStockCount === 1 ? 'item is' : 'items are'} at or below low-stock threshold
              </span>
              <span className="font-bold underline shrink-0">
                {lowStockOnly ? 'Show All Items' : 'View Low Stock Only'}
              </span>
            </button>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-1 min-w-[260px] items-center gap-2">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-[#6E5A4B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  aria-label="Search raw stock items"
                  value={stockSearch}
                  onChange={(e) => setStockSearch(e.target.value)}
                  placeholder="Search stock items by name or unit..."
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] pl-8 pr-3 py-2 text-xs text-[#2B1E16] placeholder:text-[#6E5A4B]/70 focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              <button
                type="button"
                aria-pressed={lowStockOnly}
                onClick={() => setLowStockOnly((prev) => !prev)}
                className={`px-3 py-2 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  lowStockOnly
                    ? 'border-[#C62828]/40 bg-[#C62828]/15 text-[#C62828]'
                    : 'border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[#2B1E16]'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Low Stock Only ({summary.lowStockCount})
              </button>
            </div>

            <span className="rounded-full border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1 text-xs font-medium text-[#6E5A4B] tabular-nums">
              Showing {filteredStockItems.length} of {summary.items.length}
            </span>
          </div>

          {loadError && (
            <div
              role="alert"
              className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828] flex items-center justify-between gap-2"
            >
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => void loadSummary()}
                className="px-2.5 py-1 rounded border border-[#C62828]/35 bg-[#FFFFFF] hover:bg-[#F3EADA] text-[11px] font-semibold text-[#C62828] shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          <div className="flex-1 overflow-auto rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] shadow-[0_2px_8px_rgba(43,30,22,0.06)]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[#F3EADA] border-b border-[#E3D7C5] text-[#6E5A4B] font-semibold">
                <tr>
                  <th scope="col" className="px-4 py-2.5">Item</th>
                  <th scope="col" className="px-4 py-2.5">Mode</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Current Qty</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Unit Cost</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Stock Worth</th>
                  <th scope="col" className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3D7C5]">
                {filteredStockItems.map((item) => {
                  const isLow = item.current_qty <= item.low_stock_threshold;
                  const worthPaise = itemWorthPaise(item);
                  return (
                    <tr key={item.id} className="hover:bg-[#F3EADA]/50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#2B1E16] flex items-center gap-1.5">
                          {item.name}
                          {isLow && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#C62828]/30 bg-[#C62828]/10 px-2 py-0.5 text-[10px] font-semibold text-[#C62828]">
                              <AlertTriangle className="w-3 h-3" /> Low
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#6E5A4B] tabular-nums">
                          Threshold: {formatQty(item.low_stock_threshold)} {item.unit}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded bg-[#F3EADA] border border-[#E3D7C5] px-2 py-0.5 text-[10px] font-medium text-[#2B1E16]">
                          {TRACKING_MODE_LABEL[item.tracking_mode] ?? item.tracking_mode}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-[#2B1E16] tabular-nums">
                        {formatQty(item.current_qty)} {item.unit}
                      </td>
                      <td className="px-4 py-3 text-right text-[#6E5A4B] tabular-nums">
                        {formatCurrency(item.unit_cost_paise, currencySymbol)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-[#2E7D4F] tabular-nums">
                        {formatCurrency(worthPaise, currencySymbol)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openMovementModal(item, 'PURCHASE')}
                            className="px-2.5 py-1 rounded-lg border border-[#2E7D4F]/30 bg-[#2E7D4F]/10 hover:bg-[#2E7D4F]/20 text-[#2E7D4F] font-semibold flex items-center gap-1"
                          >
                            <PackagePlus className="w-3 h-3" /> Purchase
                          </button>
                          <button
                            type="button"
                            onClick={() => openMovementModal(item, 'WASTAGE')}
                            className="px-2.5 py-1 rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 hover:bg-[#C62828]/20 text-[#C62828] font-semibold"
                          >
                            Wastage
                          </button>
                          <button
                            type="button"
                            onClick={() => openMovementModal(item, 'ADJUSTMENT')}
                            className="px-2.5 py-1 rounded-lg border border-[#D98A1F]/40 bg-[#D98A1F]/15 hover:bg-[#D98A1F]/25 text-[#2B1E16] font-semibold flex items-center gap-1"
                          >
                            <SlidersHorizontal className="w-3 h-3" /> Adjustment
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditItemModal(item)}
                            className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold"
                          >
                            Edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {loadingSummary && summary.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#6E5A4B]">
                      Loading inventory items...
                    </td>
                  </tr>
                )}
                {!loadingSummary && summary.items.length > 0 && filteredStockItems.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#6E5A4B]">
                      <div className="flex flex-col items-center gap-2.5">
                        <span>No stock items match the current search or low-stock filter.</span>
                        {(stockSearch.trim() || lowStockOnly) && (
                          <button
                            type="button"
                            onClick={() => {
                              setStockSearch('');
                              setLowStockOnly(false);
                            }}
                            className="px-3 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
                          >
                            Clear filters
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
                {!loadingSummary && summary.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#6E5A4B]">
                      <div className="flex flex-col items-center gap-2.5">
                        <span>
                          No inventory items yet. Track raw ingredients or packaged drinks here.
                        </span>
                        <button
                          type="button"
                          onClick={openNewItemModal}
                          className="px-3.5 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] text-xs font-bold text-[#FFFFFF] inline-flex items-center gap-1.5"
                        >
                          <PlusCircle className="w-3.5 h-3.5" /> + Add Stock Item
                        </button>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Stock Movement Modal */}
      {movementTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-xs p-4">
          <div
            ref={movementDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Record Stock Movement"
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_8px_24px_rgba(43,30,22,0.18)] focus:outline-none"
          >
            <h3 className="text-base font-bold text-[#2B1E16] mb-3">
              {MOVEMENT_LABEL[movementTarget.type]} — {movementTarget.item.name}
            </h3>
            <form onSubmit={(e) => void handleMovementSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="mov-qty-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Quantity ({movementTarget.item.unit})
                </label>
                <input
                  id="mov-qty-input"
                  type="text"
                  inputMode="decimal"
                  value={movQty}
                  onChange={(e) => setMovQty(e.target.value)}
                  placeholder={movementTarget.type === 'ADJUSTMENT' ? 'e.g. +5 or -2' : 'e.g. 10'}
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                  autoFocus
                />
                <p className="mt-1 text-[11px] text-[#6E5A4B]">
                  {movementTarget.type === 'ADJUSTMENT'
                    ? 'Signed non-zero adjustment: positive (+) adds stock, negative (-) deducts stock.'
                    : movementTarget.type === 'PURCHASE'
                      ? 'Enter a positive quantity purchased to add to stock.'
                      : 'Enter a positive quantity spoiled/wasted to deduct from stock.'}
                </p>
              </div>

              {movementTarget.type === 'PURCHASE' && (
                <div>
                  <label htmlFor="mov-cost-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Unit Cost ({currencySymbol})
                  </label>
                  <input
                    id="mov-cost-input"
                    type="text"
                    inputMode="decimal"
                    value={movUnitCostRs}
                    onChange={(e) => setMovUnitCostRs(e.target.value)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="mov-note-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Note
                </label>
                <input
                  id="mov-note-input"
                  type="text"
                  value={movNote}
                  onChange={(e) => setMovNote(e.target.value)}
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="mov-pin-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Owner PIN
                </label>
                <input
                  id="mov-pin-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4}
                  value={movPin}
                  onChange={(e) => {
                    setMovPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    setMovError(null);
                  }}
                  onPaste={(e) => {
                    e.preventDefault();
                    const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                    if (res.ok) {
                      setMovPin(res.value);
                      setMovError(null);
                    } else {
                      setMovError(res.error);
                    }
                  }}
                  placeholder="Enter 4-digit Owner PIN"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              {movError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
                >
                  {movError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={movSubmitting}
                  onClick={() => setMovementTarget(null)}
                  className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#6E5A4B] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={movSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-50 text-xs font-bold text-[#FFFFFF]"
                >
                  {movSubmitting ? 'Saving...' : 'Save Movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Stock Item Modal */}
      {showCatalogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-xs p-4">
          <div
            ref={catalogDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Stock Item Catalog"
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_8px_24px_rgba(43,30,22,0.18)] focus:outline-none"
          >
            <h3 className="text-base font-bold text-[#2B1E16] mb-3">
              {editingItem ? 'Edit Stock Item' : 'Add Stock Item'}
            </h3>
            <form onSubmit={(e) => void handleCatalogSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="cat-name-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Name
                </label>
                <input
                  id="cat-name-input"
                  type="text"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                  autoFocus
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="cat-unit-select" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Unit
                  </label>
                  <select
                    id="cat-unit-select"
                    value={catUnit}
                    disabled={Boolean(editingItem)}
                    onChange={(e) => setCatUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] disabled:bg-[#F3EADA] disabled:opacity-70 disabled:cursor-not-allowed focus:border-[#D98A1F] focus:outline-none"
                  >
                    <option value="pcs">pcs</option>
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="L">L</option>
                    <option value="ml">ml</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cat-mode-select" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Tracking Mode
                  </label>
                  <select
                    id="cat-mode-select"
                    value={catMode}
                    onChange={(e) => setCatMode(e.target.value as TrackingMode)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                  >
                    <option value="MANUAL">Manual Adjustment</option>
                    <option value="AUTO_SALE">Auto Sale</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="cat-qty-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Current Qty
                  </label>
                  <input
                    id="cat-qty-input"
                    type="text"
                    inputMode="decimal"
                    value={catQty}
                    disabled={Boolean(editingItem)}
                    onChange={(e) => setCatQty(e.target.value)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] tabular-nums disabled:bg-[#F3EADA] disabled:opacity-70 disabled:cursor-not-allowed focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cat-cost-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Cost ({currencySymbol})
                  </label>
                  <input
                    id="cat-cost-input"
                    type="text"
                    inputMode="decimal"
                    value={catCostRs}
                    onChange={(e) => setCatCostRs(e.target.value)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="cat-threshold-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    Low Alert
                  </label>
                  <input
                    id="cat-threshold-input"
                    type="text"
                    inputMode="decimal"
                    value={catThreshold}
                    onChange={(e) => setCatThreshold(e.target.value)}
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>
              </div>
              {editingItem && (
                <div className="space-y-0.5 text-[11px] text-[#6E5A4B]">
                  <p>Use Purchase / Wastage / Adjustment to change stock qty.</p>
                  <p>Unit is locked on existing items to prevent cost/qty scale corruption.</p>
                </div>
              )}
              <div>
                <label htmlFor="cat-pin-input" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                  Owner PIN
                </label>
                <input
                  id="cat-pin-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4}
                  value={catPin}
                  onChange={(e) => {
                    setCatPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    setCatError(null);
                  }}
                  onPaste={(e) => {
                    e.preventDefault();
                    const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                    if (res.ok) {
                      setCatPin(res.value);
                      setCatError(null);
                    } else {
                      setCatError(res.error);
                    }
                  }}
                  placeholder="Enter 4-digit Owner PIN"
                  className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                />
              </div>
              {catError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
                >
                  {catError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={catSubmitting}
                  onClick={() => setShowCatalogModal(false)}
                  className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-xs font-semibold text-[#6E5A4B] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={catSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-50 text-xs font-bold text-[#FFFFFF]"
                >
                  {catSubmitting ? 'Saving...' : 'Save Item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
