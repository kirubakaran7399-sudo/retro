import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, PackagePlus, PlusCircle, SlidersHorizontal } from 'lucide-react';
import {
  formatCurrency,
  type InventoryItem,
  type InventoryUnit,
  type TrackingMode,
} from '@retro/shared';
import type { InventorySummaryDto } from '../../shared/posApi';

interface InventoryViewProps {
  ownerPin: string;
  currencySymbol: string;
  onStatusMessage: (msg: string) => void;
}

type MovementKind = 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT';

function formatInventoryError(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : fallback;
  if (message.includes('INVENTORY_ITEM_ALREADY_EXISTS')) {
    return 'An inventory item with this name already exists (INVENTORY_ITEM_ALREADY_EXISTS). Edit the existing item or record a stock movement instead.';
  }
  return message;
}

export function InventoryView({
  ownerPin,
  currencySymbol,
  onStatusMessage,
}: InventoryViewProps) {
  const [summary, setSummary] = useState<InventorySummaryDto>({
    items: [],
    totalStockWorthPaise: 0,
    lowStockCount: 0,
  });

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

  const [showCatalogModal, setShowCatalogModal] = useState(false);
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

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await window.posApi.getInventorySummary(ownerPin);
      setSummary(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load inventory');
    }
  }, [ownerPin]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  function openMovementModal(item: InventoryItem, type: MovementKind) {
    setMovementTarget({ item, type });
    setMovQty('');
    setMovUnitCostRs(type === 'PURCHASE' ? String(item.unit_cost_paise / 100) : '');
    setMovNote('');
    setMovPin(ownerPin || '');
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
    setCatPin(ownerPin || '');
    setCatError(null);
    setShowCatalogModal(true);
  }

  function openEditItemModal(item: InventoryItem) {
    setEditingItem(item);
    setCatName(item.name);
    setCatUnit(item.unit);
    setCatQty(String(item.current_qty));
    setCatCostRs(String(item.unit_cost_paise / 100));
    setCatThreshold(String(item.low_stock_threshold));
    setCatMode(item.tracking_mode);
    setCatPin(ownerPin || '');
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
    if (
      (movementTarget.type === 'PURCHASE' || movementTarget.type === 'WASTAGE') &&
      qty <= 0
    ) {
      setMovError(`${movementTarget.type} quantity must be greater than 0.`);
      return;
    }
    if (movementTarget.type === 'ADJUSTMENT' && qty === 0) {
      setMovError('Adjustment quantity must be non-zero (+ to add, - to deduct).');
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

    movSubmitLockRef.current = true;
    setMovSubmitting(true);
    try {
      await window.posApi.recordStockMovement({
        inventoryItemId: movementTarget.item.id,
        movementType: movementTarget.type,
        qty,
        unitCostPaise,
        note: movNote.trim() || undefined,
        ownerPin: trimmedPin,
      });
      onStatusMessage(`${movementTarget.type} recorded for ${movementTarget.item.name}`);
      setMovementTarget(null);
      await loadSummary();
    } catch (err) {
      setMovError(err instanceof Error ? err.message : 'Stock update failed');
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
      initialQty = parsedQty;

      const duplicate = summary.items.some(
        (existing) => existing.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      );
      if (duplicate) {
        setCatError(
          `An inventory item named "${trimmedName}" already exists (INVENTORY_ITEM_ALREADY_EXISTS). Edit the existing item instead.`,
        );
        return;
      }
    }

    const trimmedPin = catPin.trim();
    if (!trimmedPin) {
      setCatError('Owner PIN is required.');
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
        lowStockThreshold: threshold,
        trackingMode: catMode,
        ownerPin: trimmedPin,
      });
      onStatusMessage(editingItem ? `Updated ${trimmedName}` : `Added ${trimmedName}`);
      setShowCatalogModal(false);
      await loadSummary();
    } catch (err) {
      setCatError(formatInventoryError(err, 'Save failed'));
    } finally {
      catSubmitLockRef.current = false;
      setCatSubmitting(false);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Inventory & Stock Worth</h2>
          <p className="text-xs text-slate-400">
            Track raw ingredients, packaged cold drinks, purchases, wastage, and count adjustments.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2">
            <div className="text-[10px] uppercase text-emerald-300">Total Stock Worth</div>
            <div className="text-base font-bold text-white">
              {formatCurrency(summary.totalStockWorthPaise, currencySymbol)}
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2">
            <div className="text-[10px] uppercase text-amber-300">Low Stock Items</div>
            <div className="text-base font-bold text-white">{summary.lowStockCount}</div>
          </div>

          <button
            type="button"
            onClick={openNewItemModal}
            className="px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
          >
            <PlusCircle className="w-4 h-4" /> Add Stock Item
          </button>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
        >
          {loadError}
        </div>
      )}

      <div className="flex-1 overflow-auto rounded-2xl border border-slate-800 bg-slate-900/60">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-slate-400 uppercase">
            <tr>
              <th className="px-4 py-3">Item</th>
              <th className="px-4 py-3">Mode</th>
              <th className="px-4 py-3 text-right">Current Qty</th>
              <th className="px-4 py-3 text-right">Unit Cost</th>
              <th className="px-4 py-3 text-right">Stock Worth</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {summary.items.map((item) => {
              const isLow = item.current_qty <= item.low_stock_threshold;
              const worthPaise = Math.round(Math.max(0, item.current_qty) * item.unit_cost_paise);
              return (
                <tr key={item.id} className="hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      {item.name}
                      {isLow && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] text-rose-300">
                          <AlertTriangle className="w-3 h-3" /> Low
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Threshold: {item.low_stock_threshold} {item.unit}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                      {item.tracking_mode}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-slate-100">
                    {item.current_qty} {item.unit}
                  </td>
                  <td className="px-4 py-3 text-right text-slate-300">
                    {formatCurrency(item.unit_cost_paise, currencySymbol)}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-emerald-300">
                    {formatCurrency(worthPaise, currencySymbol)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => openMovementModal(item, 'PURCHASE')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 flex items-center gap-1"
                      >
                        <PackagePlus className="w-3 h-3" /> Purchase
                      </button>
                      <button
                        type="button"
                        onClick={() => openMovementModal(item, 'WASTAGE')}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                      >
                        Wastage
                      </button>
                      <button
                        type="button"
                        onClick={() => openMovementModal(item, 'ADJUSTMENT')}
                        className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 flex items-center gap-1"
                      >
                        <SlidersHorizontal className="w-3 h-3" /> Adjustment
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditItemModal(item)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                      >
                        Edit
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {summary.items.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                  No inventory items yet. Click &ldquo;Add Stock Item&rdquo; to track raw ingredients or packaged drinks.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {movementTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Record Stock Movement"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
          >
            <h3 className="text-base font-bold text-white mb-3">
              {movementTarget.type} — {movementTarget.item.name}
            </h3>
            <form onSubmit={(e) => void handleMovementSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="mov-qty-input" className="block text-xs text-slate-300 mb-1">
                  Quantity ({movementTarget.item.unit})
                </label>
                <input
                  id="mov-qty-input"
                  type="number"
                  step="any"
                  value={movQty}
                  onChange={(e) => setMovQty(e.target.value)}
                  placeholder={movementTarget.type === 'ADJUSTMENT' ? 'e.g. +5 or -2' : 'e.g. 10'}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  {movementTarget.type === 'ADJUSTMENT'
                    ? 'Signed non-zero adjustment: positive (+) adds stock, negative (-) deducts stock.'
                    : movementTarget.type === 'PURCHASE'
                      ? 'Enter a positive quantity purchased to add to stock.'
                      : 'Enter a positive quantity spoiled/wasted to deduct from stock.'}
                </p>
              </div>

              {movementTarget.type === 'PURCHASE' && (
                <div>
                  <label htmlFor="mov-cost-input" className="block text-xs text-slate-300 mb-1">
                    Unit Cost ({currencySymbol})
                  </label>
                  <input
                    id="mov-cost-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={movUnitCostRs}
                    onChange={(e) => setMovUnitCostRs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              )}

              <div>
                <label htmlFor="mov-note-input" className="block text-xs text-slate-300 mb-1">
                  Note
                </label>
                <input
                  id="mov-note-input"
                  type="text"
                  value={movNote}
                  onChange={(e) => setMovNote(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              <div>
                <label htmlFor="mov-pin-input" className="block text-xs text-slate-300 mb-1">
                  Owner PIN
                </label>
                <input
                  id="mov-pin-input"
                  type="password"
                  inputMode="numeric"
                  value={movPin}
                  onChange={(e) => setMovPin(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              {movError && (
                <div
                  role="alert"
                  className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
                >
                  {movError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={movSubmitting}
                  onClick={() => setMovementTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={movSubmitting}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-bold text-slate-950"
                >
                  {movSubmitting ? 'Saving...' : 'Save Movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCatalogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Stock Item Catalog"
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
          >
            <h3 className="text-base font-bold text-white mb-3">
              {editingItem ? 'Edit Stock Item' : 'Add Stock Item'}
            </h3>
            <form onSubmit={(e) => void handleCatalogSubmit(e)} className="space-y-3">
              <div>
                <label htmlFor="cat-name-input" className="block text-xs text-slate-300 mb-1">
                  Name
                </label>
                <input
                  id="cat-name-input"
                  type="text"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="cat-unit-select" className="block text-xs text-slate-300 mb-1">
                    Unit
                  </label>
                  <select
                    id="cat-unit-select"
                    value={catUnit}
                    disabled={Boolean(editingItem)}
                    onChange={(e) => setCatUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <option value="pcs">pcs</option>
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="L">L</option>
                    <option value="ml">ml</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cat-mode-select" className="block text-xs text-slate-300 mb-1">
                    Tracking Mode
                  </label>
                  <select
                    id="cat-mode-select"
                    value={catMode}
                    onChange={(e) => setCatMode(e.target.value as TrackingMode)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="MANUAL">MANUAL</option>
                    <option value="AUTO_SALE">AUTO_SALE</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="cat-qty-input" className="block text-xs text-slate-300 mb-1">
                    Current Qty
                  </label>
                  <input
                    id="cat-qty-input"
                    type="number"
                    step="any"
                    min="0"
                    value={catQty}
                    disabled={Boolean(editingItem)}
                    onChange={(e) => setCatQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label htmlFor="cat-cost-input" className="block text-xs text-slate-300 mb-1">
                    Cost ({currencySymbol})
                  </label>
                  <input
                    id="cat-cost-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={catCostRs}
                    onChange={(e) => setCatCostRs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label htmlFor="cat-threshold-input" className="block text-xs text-slate-300 mb-1">
                    Low Alert
                  </label>
                  <input
                    id="cat-threshold-input"
                    type="number"
                    step="any"
                    min="0"
                    value={catThreshold}
                    onChange={(e) => setCatThreshold(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              {editingItem && (
                <div className="space-y-0.5 text-[11px] text-amber-300">
                  <p>Use Purchase / Wastage / Adjustment to change stock qty.</p>
                  <p>Unit is locked on existing items to prevent cost/qty scale corruption.</p>
                </div>
              )}
              <div>
                <label htmlFor="cat-pin-input" className="block text-xs text-slate-300 mb-1">
                  Owner PIN
                </label>
                <input
                  id="cat-pin-input"
                  type="password"
                  inputMode="numeric"
                  value={catPin}
                  onChange={(e) => setCatPin(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              {catError && (
                <div
                  role="alert"
                  className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
                >
                  {catError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={catSubmitting}
                  onClick={() => setShowCatalogModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={catSubmitting}
                  className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-bold text-slate-950"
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
