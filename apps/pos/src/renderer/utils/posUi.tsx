import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';

const KNOWN_ERROR_MESSAGES: Array<[string, string]> = [
  ['PIN_RATE_LIMITED', 'Too many incorrect PIN attempts. Please wait 30 seconds before trying again.'],
  ['PIN_ALREADY_IN_USE', 'That PIN is already assigned to another active staff account. Choose a different PIN.'],
  ['INVALID_PIN_FORMAT', 'PIN must be 4 to 8 digits.'],
  ['INVALID_OWNER_PIN', 'Incorrect Owner PIN. Please check the PIN and try again.'],
  ['INVALID_PIN', 'Incorrect staff PIN. Please check the digits and try again.'],
  [
    'INVENTORY_ITEM_ALREADY_EXISTS',
    'A stock item with this name already exists. Edit the existing item or record a stock movement instead.',
  ],
  [
    'SHORT_CODE_ALREADY_EXISTS',
    'That short code is already used by another menu item. Choose a unique short code or clear it.',
  ],
  [
    'MENU_ITEM_ALREADY_EXISTS',
    'A menu item with that name already exists in this category.',
  ],
  [
    'CATEGORY_ALREADY_EXISTS',
    'A category with that name already exists.',
  ],
  [
    'VARIANT_ALREADY_EXISTS',
    'A variant with that name already exists for this item.',
  ],
  [
    'ADDON_ALREADY_EXISTS',
    'An add-on with that name already exists.',
  ],
  ['ORDER_ALREADY_SETTLED', 'This order has already been paid and closed.'],
  [
    'OWNER_PIN_REQUIRED_FOR_DISCOUNT',
    'Owner PIN is required to apply or increase a discount.',
  ],
  ['INVALID_AGGREGATOR_ID', 'Enter the 4-digit Swiggy or Zomato order code (0000-9999).'],
  ['CANNOT_MOVE_OR_MERGE_PAID', 'Settled orders cannot be moved or merged between tables.'],
  ['INSUFFICIENT_STOCK', 'Not enough stock is available for this deduction.'],
  ['INVALID_LOGO_BMP', 'Logo must be an existing uncompressed 1-bit monochrome (.bmp) file (max 576px wide).'],
  ['POSITIVE_PRICE_REQUIRED', 'Enter at least one positive price for non-variant items.'],
];

/** Converts Electron IPC wrapper strings and internal error codes into plain POS copy. */
export function humanizePosError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
    .trim();
  if (!cleaned) return fallback;

  for (const [code, friendly] of KNOWN_ERROR_MESSAGES) {
    if (cleaned.includes(code)) return friendly;
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Non-blocking in-app confirmation dialog replacing window.confirm(). */
export function ConfirmModal({
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = true,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#2B1E16]/55 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-warm-lg"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${
                danger
                  ? 'bg-[#B42318]/10 border-[#B42318]/30 text-[#B42318]'
                  : 'bg-[#F3EADA] border-[#E3D7C5] text-[#D98A1F]'
              }`}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold tracking-tight text-[#2B1E16]">{title}</h2>
          </div>
          <button
            type="button"
            aria-label="Close confirmation"
            onClick={onCancel}
            className="w-8 h-8 rounded-lg text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] flex items-center justify-center transition-colors duration-150"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-[#4A382B] mb-5">{message}</p>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            autoFocus
            onClick={onConfirm}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold text-white ${
              danger ? 'bg-[#B42318] hover:bg-[#991B1B]' : 'bg-[#C85A28] hover:bg-[#B24C1E]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
