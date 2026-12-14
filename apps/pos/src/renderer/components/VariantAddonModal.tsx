import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { formatCurrency, type Addon, type Channel, type MenuItemVariant } from '@retro/shared';
import type { MenuItemWithDetails } from '../../shared/posApi';
import {
  QUICK_KITCHEN_NOTES,
  getChannelPricePaise,
  getItemAvailableAddons,
  type CartAddonSelection,
} from '../types';

interface VariantAddonModalProps {
  item: MenuItemWithDetails;
  allAddons: Addon[];
  channel: Channel;
  currencySymbol: string;
  initialVariantId?: number | null;
  initialAddons?: CartAddonSelection[];
  initialNotes?: string | null;
  initialQty?: number;
  kotPrintedQty?: number;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (selection: {
    variant: MenuItemVariant | null;
    addons: CartAddonSelection[];
    notes: string | null;
    qty: number;
  }) => void;
}

export function VariantAddonModal({
  item,
  allAddons,
  channel,
  currencySymbol,
  initialVariantId = null,
  initialAddons = [],
  initialNotes = null,
  initialQty = 1,
  kotPrintedQty = 0,
  confirmLabel = 'Add to Order',
  onCancel,
  onConfirm,
}: VariantAddonModalProps) {
  const isKotLocked = kotPrintedQty > 0;
  const minQty = Math.max(1, kotPrintedQty);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const activeVariants = useMemo(
    () => item.variants.filter((v) => v.is_active),
    [item.variants],
  );
  const availableAddons = useMemo(
    () => getItemAvailableAddons(item, allAddons),
    [item, allAddons],
  );

  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(() => {
    if (initialVariantId !== null) return initialVariantId;
    return activeVariants.length > 0 ? activeVariants[0].id : null;
  });

  const [selectedAddonIds, setSelectedAddonIds] = useState<number[]>(() =>
    initialAddons.map((a) => a.addonId),
  );
  const [notes, setNotes] = useState<string>(initialNotes ?? '');
  const [qty, setQty] = useState<number>(Math.max(minQty, initialQty));

  const selectedVariant =
    activeVariants.find((v) => v.id === selectedVariantId) ?? null;

  const basePricePaise = selectedVariant
    ? getChannelPricePaise(selectedVariant, channel)
    : getChannelPricePaise(item, channel);

  const selectedAddons: CartAddonSelection[] = availableAddons
    .filter((a) => selectedAddonIds.includes(a.id))
    .map((a) => ({
      addonId: a.id,
      name: a.name,
      pricePaise: a.price_paise,
      qtyPerItem: 1,
    }));

  const unitTotalPaise =
    basePricePaise + selectedAddons.reduce((sum, a) => sum + a.pricePaise * a.qtyPerItem, 0);

  function toggleAddon(addonId: number) {
    if (isKotLocked) return;
    setSelectedAddonIds((prev) =>
      prev.includes(addonId) ? prev.filter((id) => id !== addonId) : [...prev, addonId],
    );
  }

  function toggleQuickNote(chip: string) {
    if (isKotLocked) return;
    setNotes((prev) => {
      const parts = prev
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const exists = parts.some((p) => p.toLowerCase() === chip.toLowerCase());
      const next = exists
        ? parts.filter((p) => p.toLowerCase() !== chip.toLowerCase())
        : [...parts, chip];
      return next.join(', ');
    });
  }

  function handleConfirm() {
    onConfirm({
      variant: selectedVariant,
      addons: selectedAddons,
      notes: isKotLocked ? initialNotes : notes.trim() ? notes.trim() : null,
      qty,
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Customize ${item.name}`}
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl max-h-[90vh] overflow-y-auto focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-bold text-white">{item.name}</h2>
            <p className="text-xs text-slate-400">
              Unit Price: {formatCurrency(unitTotalPaise, currencySymbol)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close customize modal"
            onClick={onCancel}
            className="text-slate-400 hover:text-white p-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isKotLocked && (
          <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            KOT already printed ({kotPrintedQty}). Variant and add-ons are locked; reducing below{' '}
            {kotPrintedQty} requires the Cancel KOT Owner-PIN button.
          </div>
        )}

        {activeVariants.length > 0 && (
          <div className="mb-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
              Select Variant
            </p>
            <div className="grid grid-cols-2 gap-2">
              {activeVariants.map((variant) => {
                const isSelected = variant.id === selectedVariant?.id;
                const price = getChannelPricePaise(variant, channel);
                return (
                  <button
                    key={variant.id}
                    type="button"
                    disabled={isKotLocked}
                    onClick={() => setSelectedVariantId(variant.id)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      isSelected
                        ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                        : 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-500'
                    } ${isKotLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    <div className="text-sm font-semibold">{variant.name}</div>
                    <div className="text-xs text-slate-400">
                      {formatCurrency(price, currencySymbol)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {availableAddons.length > 0 && (
          <div className="mb-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
              Add-ons
            </p>
            <div className="grid grid-cols-2 gap-2">
              {availableAddons.map((addon) => {
                const checked = selectedAddonIds.includes(addon.id);
                return (
                  <button
                    key={addon.id}
                    type="button"
                    disabled={isKotLocked}
                    onClick={() => toggleAddon(addon.id)}
                    className={`rounded-xl border px-3 py-2 text-left transition flex items-center justify-between gap-2 ${
                      checked
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-500'
                    } ${isKotLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    <span className="text-xs font-medium">{addon.name}</span>
                    <span className="text-xs text-slate-400">
                      +{formatCurrency(addon.price_paise, currencySymbol)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mb-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
            Kitchen Notes
          </p>
          {isKotLocked && (
            <p className="mb-2 text-[11px] text-amber-300">
              Notes locked after KOT print — use Split Line for new items
            </p>
          )}
          <div className="flex flex-wrap gap-1.5 mb-2">
            {QUICK_KITCHEN_NOTES.map((chip) => {
              const active = notes
                .split(',')
                .some((p) => p.trim().toLowerCase() === chip.toLowerCase());
              return (
                <button
                  key={chip}
                  type="button"
                  disabled={isKotLocked}
                  onClick={() => toggleQuickNote(chip)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    active
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500'
                  } ${isKotLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                >
                  {chip}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            aria-label="Custom kitchen note"
            disabled={isKotLocked}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional custom kitchen instruction..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
          />
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-slate-800">
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400">Qty</span>
            <button
              type="button"
              disabled={qty <= minQty}
              onClick={() => setQty((q) => Math.max(minQty, q - 1))}
              className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold"
            >
              -
            </button>
            <span className="w-8 text-center text-sm font-bold text-white">{qty}</span>
            <button
              type="button"
              onClick={() => setQty((q) => q + 1)}
              className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold"
            >
              +
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950"
            >
              {confirmLabel} ({formatCurrency(unitTotalPaise * qty, currencySymbol)})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
