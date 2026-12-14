import { useEffect, useMemo, useRef, useState } from 'react';
import { Split, Trash2, X } from 'lucide-react';
import { formatCurrency, type Addon, type Channel, type MenuItemVariant } from '@retro/shared';
import type { MenuItemWithDetails } from '../../shared/posApi';
import {
  QUICK_KITCHEN_NOTES,
  getChannelPricePaise,
  getItemAvailableAddons,
  type CartAddonSelection,
} from '../types';

const UI_CURRENCY = '₹';

type DiscountMode = 'RUPEES' | 'PERCENT';

export interface VariantAddonModalConfirmPayload {
  variant: MenuItemVariant | null;
  addons: CartAddonSelection[];
  notes: string | null;
  qty: number;
  discountPaise: number;
  ownerPin?: string;
}

interface VariantAddonModalProps {
  item: MenuItemWithDetails;
  allAddons: Addon[];
  channel: Channel;
  currencySymbol?: string;
  initialVariantId?: number | null;
  initialAddons?: CartAddonSelection[];
  initialNotes?: string | null;
  initialQty?: number;
  initialDiscountPaise?: number;
  existingDiscountApproved?: boolean;
  kotPrintedQty?: number;
  isEditing?: boolean;
  confirmLabel?: string;
  onCancel: () => void;
  onRemoveLine?: () => void;
  onSplitLine?: () => void;
  onConfirm: (selection: VariantAddonModalConfirmPayload) => void;
}

function sanitizePositiveInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) return cleaned;
  return `${cleaned.slice(0, dotIdx)}.${cleaned.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2)}`;
}

function formatPaiseInput(paise: number): string {
  if (paise <= 0) return '';
  const rupees = paise / 100;
  return Number.isInteger(rupees) ? String(rupees) : rupees.toFixed(2);
}

export function VariantAddonModal({
  item,
  allAddons,
  channel,
  initialVariantId = null,
  initialAddons = [],
  initialNotes = null,
  initialQty = 1,
  initialDiscountPaise = 0,
  existingDiscountApproved = false,
  kotPrintedQty = 0,
  isEditing = false,
  confirmLabel = 'Add to Order',
  onCancel,
  onRemoveLine,
  onSplitLine,
  onConfirm,
}: VariantAddonModalProps) {
  const isKotLocked = kotPrintedQty > 0;
  const minQty = Math.max(1, kotPrintedQty);
  const dialogRef = useRef<HTMLDivElement>(null);
  const verifyingRef = useRef(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const activeVariants = useMemo(
    () => item.variants.filter((v) => v.is_active),
    [item.variants],
  );
  const availableAddons = useMemo(
    () => getItemAvailableAddons(item, allAddons),
    [item, allAddons],
  );

  const initialVariantWasDeactivated =
    initialVariantId !== null &&
    !activeVariants.some((v) => v.id === initialVariantId);

  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(() => {
    if (isKotLocked && initialVariantId !== null) {
      return initialVariantId;
    }
    if (initialVariantId !== null && activeVariants.some((v) => v.id === initialVariantId)) {
      return initialVariantId;
    }
    return activeVariants.length > 0 ? activeVariants[0].id : null;
  });

  const [selectedAddonIds, setSelectedAddonIds] = useState<number[]>(() =>
    initialAddons.map((a) => a.addonId),
  );
  const [notes, setNotes] = useState<string>(initialNotes ?? '');
  const [qty, setQty] = useState<number>(Math.max(minQty, initialQty));

  const [discountMode, setDiscountMode] = useState<DiscountMode>('RUPEES');
  const [discountInput, setDiscountInput] = useState<string>(() =>
    formatPaiseInput(Math.max(0, Math.round(initialDiscountPaise))),
  );
  const [ownerPin, setOwnerPin] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!verifyingRef.current) {
          onCancelRef.current();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const selectedVariant: MenuItemVariant | null = useMemo(() => {
    if (selectedVariantId === null) return activeVariants[0] ?? null;
    const fromActive = activeVariants.find((v) => v.id === selectedVariantId);
    if (fromActive) return fromActive;
    if (isKotLocked) {
      return item.variants.find((v) => v.id === selectedVariantId) ?? null;
    }
    return activeVariants[0] ?? null;
  }, [activeVariants, isKotLocked, item.variants, selectedVariantId]);

  const variantMissingError =
    (item.has_variants || activeVariants.length > 0) && selectedVariant === null;

  const basePricePaise = selectedVariant
    ? getChannelPricePaise(selectedVariant, channel)
    : getChannelPricePaise(item, channel);

  const selectedAddons: CartAddonSelection[] = isKotLocked
    ? initialAddons
    : availableAddons
        .filter((a) => selectedAddonIds.includes(a.id))
        .map((a) => ({
          addonId: a.id,
          name: a.name,
          pricePaise: a.price_paise,
          qtyPerItem: 1,
        }));

  const unitTotalPaise =
    basePricePaise + selectedAddons.reduce((sum, a) => sum + a.pricePaise * a.qtyPerItem, 0);
  const grossLinePaise = unitTotalPaise * qty;

  const parsedDiscount = Number(discountInput);
  const safeDiscountValue = Number.isFinite(parsedDiscount) && parsedDiscount > 0 ? parsedDiscount : 0;
  const rawDiscountPaise =
    discountMode === 'PERCENT'
      ? Math.round((grossLinePaise * Math.min(100, safeDiscountValue)) / 100)
      : Math.round(safeDiscountValue * 100);
  const discountPaise = Math.min(grossLinePaise, Math.max(0, rawDiscountPaise));
  const netLinePaise = Math.max(0, grossLinePaise - discountPaise);

  const needsOwnerPin =
    discountPaise > 0 && (discountPaise !== initialDiscountPaise || !existingDiscountApproved);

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

  function handleDiscountModeSwitch(nextMode: DiscountMode) {
    if (nextMode === discountMode) return;
    setDiscountMode(nextMode);
    if (discountPaise <= 0 || grossLinePaise <= 0) {
      setDiscountInput('');
      return;
    }
    if (nextMode === 'PERCENT') {
      const pct = (discountPaise / grossLinePaise) * 100;
      setDiscountInput(Number.isInteger(pct) ? String(pct) : pct.toFixed(1));
    } else {
      setDiscountInput(formatPaiseInput(discountPaise));
    }
  }

  async function handleConfirm() {
    if (verifyingRef.current || variantMissingError) return;
    setError(null);

    let verifiedPin: string | undefined;
    if (needsOwnerPin) {
      const trimmedPin = ownerPin.trim();
      if (!trimmedPin) {
        setError('Owner PIN is required to apply a line discount.');
        return;
      }
      verifyingRef.current = true;
      setVerifyingPin(true);
      try {
        const owner = await window.posApi.verifyOwnerPin(trimmedPin);
        if (!owner) {
          setError('Invalid Owner PIN.');
          return;
        }
        verifiedPin = trimmedPin;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to verify Owner PIN.');
        return;
      } finally {
        verifyingRef.current = false;
        setVerifyingPin(false);
      }
    }

    onConfirm({
      variant: selectedVariant,
      addons: selectedAddons,
      notes: isKotLocked ? initialNotes : notes.trim() ? notes.trim() : null,
      qty,
      discountPaise,
      ownerPin: verifiedPin,
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-[1px] p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Customize ${item.name}`}
        className="w-full max-w-lg rounded-[12px] border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_12px_36px_rgba(43,30,22,0.16)] max-h-[90vh] overflow-y-auto focus:outline-none text-[#2B1E16]"
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#E3D7C5] mb-4">
          <div>
            <h2 className="text-lg font-bold text-[#2B1E16]">{item.name}</h2>
            <p className="text-xs text-[#6E5A4B] tabular-nums mt-0.5">
              Unit Price: {formatCurrency(unitTotalPaise, UI_CURRENCY)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close customize modal"
            disabled={verifyingPin}
            onClick={() => {
              if (!verifyingPin) onCancel();
            }}
            className="w-8 h-8 rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] disabled:opacity-45 text-[#6E5A4B] hover:text-[#2B1E16] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isKotLocked && (
          <div className="mb-4 rounded-[8px] border border-[#D98A1F]/50 bg-[#D98A1F]/12 px-3 py-2 text-xs text-[#2B1E16]">
            KOT already printed ({kotPrintedQty}). Variant and add-ons are locked; reducing below{' '}
            {kotPrintedQty} requires the Cancel KOT Owner-PIN button.
          </div>
        )}

        {initialVariantWasDeactivated && !isKotLocked && selectedVariant && (
          <div className="mb-4 rounded-[8px] border border-[#D98A1F]/50 bg-[#F3EADA] px-3 py-2 text-xs text-[#2B1E16]">
            Previously selected variant was deactivated. Switched to{' '}
            <strong>{selectedVariant.name}</strong>.
          </div>
        )}

        {variantMissingError && (
          <div
            role="alert"
            className="mb-4 rounded-[8px] border border-[#C62828]/40 bg-[#C62828]/10 px-3 py-2 text-xs font-medium text-[#C62828]"
          >
            No active variants available for this item.
          </div>
        )}

        {(activeVariants.length > 0 || (isKotLocked && selectedVariant)) && (
          <div className="mb-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-2">
              Select Variant
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(activeVariants.length > 0
                ? activeVariants
                : selectedVariant
                  ? [selectedVariant]
                  : []
              ).map((variant) => {
                const isSelected = variant.id === selectedVariant?.id;
                const price = getChannelPricePaise(variant, channel);
                return (
                  <button
                    key={variant.id}
                    type="button"
                    disabled={isKotLocked}
                    onClick={() => setSelectedVariantId(variant.id)}
                    className={`rounded-[8px] border px-3 py-2 text-left transition ${
                      isSelected
                        ? 'border-[#D98A1F] bg-[#D98A1F]/15 text-[#2B1E16]'
                        : 'border-[#E3D7C5] bg-[#FBF6EE] text-[#2B1E16] hover:bg-[#F3EADA]'
                    } ${isKotLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    <div className="text-sm font-semibold">{variant.name}</div>
                    <div className="text-xs text-[#6E5A4B] tabular-nums">
                      {formatCurrency(price, UI_CURRENCY)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {availableAddons.length > 0 && (
          <div className="mb-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-2">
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
                    className={`rounded-[8px] border px-3 py-2 text-left transition flex items-center justify-between gap-2 ${
                      checked
                        ? 'border-[#2E7D4F] bg-[#2E7D4F]/12 text-[#2B1E16]'
                        : 'border-[#E3D7C5] bg-[#FBF6EE] text-[#2B1E16] hover:bg-[#F3EADA]'
                    } ${isKotLocked ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    <span className="text-xs font-semibold truncate">{addon.name}</span>
                    <span className="text-xs text-[#6E5A4B] tabular-nums shrink-0">
                      +{formatCurrency(addon.price_paise, UI_CURRENCY)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mb-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B] mb-2">
            Kitchen Note
          </p>
          {isKotLocked && (
            <p className="mb-2 text-[11px] text-[#6E5A4B]">
              Notes locked after KOT print — use Split Line for new items.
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
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                    active
                      ? 'border-[#D98A1F] bg-[#D98A1F]/18 text-[#2B1E16]'
                      : 'border-[#E3D7C5] bg-[#F3EADA] text-[#6E5A4B] hover:text-[#2B1E16]'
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
            className="w-full rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] placeholder:text-[#6E5A4B]/70 focus:border-[#D98A1F] focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
          />
        </div>

        {/* Line Discount */}
        <div className="mb-4 rounded-[8px] border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#6E5A4B]">
              Line Discount
            </span>
            <div
              role="group"
              aria-label="Line discount mode"
              className="inline-flex rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] p-0.5"
            >
              <button
                type="button"
                onClick={() => handleDiscountModeSwitch('RUPEES')}
                className={`px-2.5 py-0.5 rounded-[6px] text-xs font-bold transition ${
                  discountMode === 'RUPEES'
                    ? 'bg-[#D98A1F] text-[#FFFFFF]'
                    : 'text-[#6E5A4B] hover:text-[#2B1E16]'
                }`}
              >
                ₹
              </button>
              <button
                type="button"
                onClick={() => handleDiscountModeSwitch('PERCENT')}
                className={`px-2.5 py-0.5 rounded-[6px] text-xs font-bold transition ${
                  discountMode === 'PERCENT'
                    ? 'bg-[#D98A1F] text-[#FFFFFF]'
                    : 'text-[#6E5A4B] hover:text-[#2B1E16]'
                }`}
              >
                %
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <input
              type="text"
              inputMode="decimal"
              aria-label={discountMode === 'PERCENT' ? 'Line discount percent' : 'Line discount rupees'}
              value={discountInput}
              onChange={(e) => setDiscountInput(sanitizePositiveInput(e.target.value))}
              placeholder={discountMode === 'PERCENT' ? '0 %' : '0.00'}
              className="flex-1 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1.5 text-sm font-semibold tabular-nums text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
            />
            <div className="text-right text-xs tabular-nums">
              <div className="text-[#2E7D4F] font-semibold">
                -{formatCurrency(discountPaise, UI_CURRENCY)}
              </div>
              <div className="text-[#6E5A4B]">
                Net {formatCurrency(netLinePaise, UI_CURRENCY)}
              </div>
            </div>
          </div>

          {needsOwnerPin && (
            <div className="pt-1">
              <label
                htmlFor="line-discount-owner-pin"
                className="block text-xs font-semibold text-[#B83B2A] mb-1"
              >
                Owner PIN required for line discount
              </label>
              <input
                id="line-discount-owner-pin"
                type="password"
                inputMode="numeric"
                aria-label="Owner PIN for line discount"
                value={ownerPin}
                onChange={(e) => setOwnerPin(e.target.value)}
                placeholder="Enter Owner PIN"
                className="w-full rounded-[8px] border border-[#D98A1F] bg-[#FFFFFF] px-3 py-1.5 text-sm text-[#2B1E16] focus:outline-none"
              />
            </div>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 rounded-[8px] bg-[#C62828]/10 border border-[#C62828]/35 px-3 py-2 text-xs font-medium text-[#C62828]"
          >
            {error}
          </div>
        )}

        {isEditing && (onSplitLine || onRemoveLine) && (
          <div className="mb-3 flex items-center gap-2">
            {onSplitLine && (
              <button
                type="button"
                disabled={verifyingPin}
                onClick={onSplitLine}
                className="flex-1 py-2 px-3 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/70 disabled:opacity-45 text-xs font-semibold text-[#2B1E16] inline-flex items-center justify-center gap-1.5"
              >
                <Split className="w-3.5 h-3.5 text-[#6E5A4B]" /> Split Line
              </button>
            )}
            {onRemoveLine && (
              <button
                type="button"
                disabled={verifyingPin}
                onClick={onRemoveLine}
                className="flex-1 py-2 px-3 rounded-[8px] border border-[#C62828]/35 bg-[#C62828]/8 hover:bg-[#C62828]/15 disabled:opacity-45 text-xs font-semibold text-[#C62828] inline-flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isKotLocked ? 'Cancel KOT Item' : 'Remove Line'}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-3 border-t border-[#E3D7C5]">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#6E5A4B]">Qty</span>
            <button
              type="button"
              aria-label="Decrease quantity"
              disabled={qty <= minQty || verifyingPin}
              onClick={() => setQty((q) => Math.max(minQty, q - 1))}
              className="w-8 h-8 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/70 disabled:opacity-40 disabled:cursor-not-allowed text-[#2B1E16] font-bold"
            >
              -
            </button>
            <span className="w-8 text-center text-sm font-bold text-[#2B1E16] tabular-nums">
              {qty}
            </span>
            <button
              type="button"
              aria-label="Increase quantity"
              disabled={verifyingPin}
              onClick={() => setQty((q) => q + 1)}
              className="w-8 h-8 rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/70 disabled:opacity-40 text-[#2B1E16] font-bold"
            >
              +
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={verifyingPin}
              onClick={onCancel}
              className="px-4 py-2 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={variantMissingError || verifyingPin}
              onClick={() => void handleConfirm()}
              className="px-4 py-2 rounded-[8px] bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-45 text-xs font-bold text-[#FFFFFF] tabular-nums"
            >
              {verifyingPin
                ? 'Verifying...'
                : `${confirmLabel} (${formatCurrency(netLinePaise, UI_CURRENCY)})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
