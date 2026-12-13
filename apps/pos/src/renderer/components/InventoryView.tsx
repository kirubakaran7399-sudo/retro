import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, PackagePlus, PlusCircle } from 'lucide-react';
import {
  formatCurrency,
  type InventoryItem,
  type InventoryUnit,
  type TrackingMode,
} from '@retro/shared';
import type { InventorySummaryDto } from '../../shared/posApi';

interface InventoryViewProps {
  currencySymbol: string;
  onStatusMessage: (msg: string) => void;
}

export function InventoryView({ currencySymbol, onStatusMessage }: InventoryViewProps) {
  const [summary, setSummary] = useState<InventorySummaryDto>({
    items: [],
    totalStockWorthPaise: 0,
    lowStockCount: 0,
  });

  const [movementTarget, setMovementTarget] = useState<{
    item: InventoryItem;
    type: 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT';
  } | null>(null);
  const [movQty, setMovQty] = useState('');
  const [movUnitCostRs, setMovUnitCostRs] = useState('');
  const [movNote, setMovNote] = useState('');
  const [movPin, setMovPin] = useState('');
  const [movError, setMovError] = useState<string | null>(null);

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

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await window.posApi.getInventorySummary();
      setSummary(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load inventory');
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  function openNewItemModal() {
    setEditingItem(null);
    setCatName('');
    setCatUnit('pcs');
    setCatQty('0');
    setCatCostRs('0');
    setCatThreshold('5');
    setCatMode('MANUAL');
    setCatPin('');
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
    setCatPin('');
    setCatError(null);
    setShowCatalogModal(true);
  }

  async function handleMovementSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!movementTarget) return;
    setMovError(null);
    const qty = Number(movQty);
    if (!Number.isFinite(qty) || qty === 0) {
      setMovError('Enter a valid quantity.');
      return;
    }
    try {
      await window.posApi.recordStockMovement({
        inventoryItemId: movementTarget.item.id,
        movementType: movementTarget.type,
        qty,
        unitCostPaise:
          movementTarget.type === 'PURCHASE' && movUnitCostRs.trim()
            ? Math.round(Number(movUnitCostRs) * 100)
            : undefined,
        note: movNote.trim() || undefined,
        ownerPin: movPin.trim(),
      });
      onStatusMessage(`${movementTarget.type} recorded for ${movementTarget.item.name}`);
      setMovementTarget(null);
      await loadSummary();
    } catch (err) {
      setMovError(err instanceof Error ? err.message : 'Stock update failed');
    }
  }

  async function handleCatalogSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCatError(null);
    try {
      await window.posApi.upsertInventoryItem({
        id: editingItem?.id,
        name: catName,
        unit: catUnit,
        currentQty: editingItem ? undefined : Number(catQty),
        unitCostPaise: Math.round(Number(catCostRs) * 100),
        lowStockThreshold: Number(catThreshold),
        trackingMode: catMode,
        ownerPin: catPin.trim(),
      });
      onStatusMessage(editingItem ? `Updated ${catName}` : `Added ${catName}`);
      setShowCatalogModal(false);
      await loadSummary();
    } catch (err) {
      setCatError(err instanceof Error ? err.message : 'Save failed');
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 p-5 gap-4 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">Inventory & Stock Worth</h2>
          <p className="text-xs text-slate-400">
            Track raw ingredients, packaged cold drinks, purchases, and wastage.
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

      <div className="flex-1 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900/60">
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
                        onClick={() => {
                          setMovementTarget({ item, type: 'PURCHASE' });
                          setMovQty('');
                          setMovUnitCostRs(String(item.unit_cost_paise / 100));
                          setMovNote('');
                          setMovPin('');
                          setMovError(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 flex items-center gap-1"
                      >
                        <PackagePlus className="w-3 h-3" /> Purchase
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMovementTarget({ item, type: 'WASTAGE' });
                          setMovQty('');
                          setMovUnitCostRs('');
                          setMovNote('');
                          setMovPin('');
                          setMovError(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                      >
                        Wastage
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
                <label className="block text-xs text-slate-300 mb-1">
                  Quantity ({movementTarget.item.unit})
                </label>
                <input
                  type="number"
                  step="any"
                  value={movQty}
                  onChange={(e) => setMovQty(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>

              {movementTarget.type === 'PURCHASE' && (
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Unit Cost (Rs.)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={movUnitCostRs}
                    onChange={(e) => setMovUnitCostRs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs text-slate-300 mb-1">Note</label>
                <input
                  type="text"
                  value={movNote}
                  onChange={(e) => setMovNote(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-300 mb-1">Owner PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={movPin}
                  onChange={(e) => setMovPin(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>

              {movError && (
                <div className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                  {movError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setMovementTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-amber-500 text-xs font-bold text-slate-950"
                >
                  Save Movement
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
                <label className="block text-xs text-slate-300 mb-1">Name</label>
                <input
                  type="text"
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Unit</label>
                  <select
                    value={catUnit}
                    onChange={(e) => setCatUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="pcs">pcs</option>
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="L">L</option>
                    <option value="ml">ml</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Tracking Mode</label>
                  <select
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
                  <label className="block text-xs text-slate-300 mb-1">Current Qty</label>
                  <input
                    type="number"
                    step="any"
                    value={catQty}
                    disabled={Boolean(editingItem)}
                    onChange={(e) => setCatQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Cost (Rs.)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={catCostRs}
                    onChange={(e) => setCatCostRs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Low Alert</label>
                  <input
                    type="number"
                    step="any"
                    value={catThreshold}
                    onChange={(e) => setCatThreshold(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              {editingItem && (
                <p className="text-[11px] text-amber-300">
                  Use Purchase / Wastage / Adjustment to change stock qty
                </p>
              )}
              <div>
                <label className="block text-xs text-slate-300 mb-1">Owner PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  value={catPin}
                  onChange={(e) => setCatPin(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
              {catError && (
                <div className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
                  {catError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCatalogModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-xs text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-amber-500 text-xs font-bold text-slate-950"
                >
                  Save Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
