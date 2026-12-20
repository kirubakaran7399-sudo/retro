import { useEffect, useRef, useState } from 'react';
import { Banknote, CheckCircle2, CreditCard, Smartphone, Split, X } from 'lucide-react';
import {
  calculateOrderTotals,
  formatCurrency,
  normalizeIndianPhone,
  parseRupeesToPaise as parseSharedRupeesToPaise,
  type Channel,
  type GstLiability,
} from '@retro/shared';
import type { PaymentInputDto } from '../../shared/posApi';
import {
  humanizePosError,
  normalizeDecimalRupeesOnBlur,
  parseStrict4DigitPinPaste,
  sanitizeDecimalRupeesInput,
  useDialogFocusTrap,
} from '../utils/posUi';

function isPinError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /INVALID_OWNER_PIN|PIN_RATE_LIMITED|OWNER_PIN_REQUIRED|INVALID_PIN_FORMAT/.test(msg);
}

type TenderTab = 'CASH' | 'UPI' | 'CARD' | 'SPLIT';
type SplitMethod = 'CASH' | 'UPI' | 'CARD';

export interface CheckoutConfirmPayload {
  packagingPaise: number;
  discountPaise: number;
  ownerPin?: string;
  payments: PaymentInputDto[];
  customerPhone: string | null;
  customerName: string | null;
  externalAggregatorId: string | null;
}

interface CheckoutModalProps {
  isOpen?: boolean;
  channel: Channel;
  gstEnabled?: boolean;
  currencySymbol: string;
  subtotalPaise: number;
  initialPackagingPaise: number;
  initialDiscountPaise: number;
  lineDiscountPaise?: number;
  existingDiscountApproved: boolean;
  initialRiderCode: string;
  tableNumber: string | null;
  onCancel: () => void;
  onConfirmSettle: (payload: CheckoutConfirmPayload) => Promise<void>;
  onSubmittingChange?: (submitting: boolean) => void;
}

const CASH_DENOMINATIONS = [100, 200, 500] as const;
const SPLIT_METHODS: readonly SplitMethod[] = ['CASH', 'UPI', 'CARD'];
const UI_CURRENCY = '₹';

function sanitizeNonNegativeRupees(raw: string): string {
  return sanitizeDecimalRupeesInput(raw);
}

function parseRupeesToPaise(raw: string): number {
  return parseSharedRupeesToPaise(raw) ?? 0;
}

function formatPaiseToInput(paise: number): string {
  if (paise <= 0) return '0';
  const rupees = paise / 100;
  return Number.isInteger(rupees) ? String(rupees) : rupees.toFixed(2);
}

function formatChannelLabel(channel: Channel, tableNumber: string | null): string {
  if (channel === 'DINE_IN') return tableNumber ? `Dine-In (${tableNumber})` : 'Dine-In';
  if (channel === 'TAKEAWAY') return 'Takeaway';
  if (channel === 'SWIGGY') return 'Swiggy';
  return 'Zomato';
}

function formatMethodLabel(method: SplitMethod): string {
  if (method === 'CASH') return 'Cash';
  if (method === 'UPI') return 'UPI';
  return 'Card';
}

export function CheckoutModal({
  isOpen = true,
  channel,
  gstEnabled = true,
  currencySymbol: _currencySymbol,
  subtotalPaise,
  initialPackagingPaise,
  initialDiscountPaise,
  lineDiscountPaise = 0,
  existingDiscountApproved,
  initialRiderCode,
  tableNumber,
  onCancel,
  onConfirmSettle,
  onSubmittingChange,
}: CheckoutModalProps) {
  const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
  const gstLiability: GstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';
  const clampedLineDiscountPaise = Math.max(0, Math.round(lineDiscountPaise));
  const clampedInitialPackaging = Math.max(0, Math.round(initialPackagingPaise));
  const clampedInitialOrderDiscount = Math.min(
    Math.max(0, Math.round(initialDiscountPaise)),
    Math.max(0, subtotalPaise + clampedInitialPackaging - clampedLineDiscountPaise),
  );

  const [packagingRupees, setPackagingRupees] = useState(() =>
    clampedInitialPackaging > 0 ? formatPaiseToInput(clampedInitialPackaging) : '0',
  );
  const [discountRupees, setDiscountRupees] = useState(() =>
    clampedInitialOrderDiscount > 0 ? formatPaiseToInput(clampedInitialOrderDiscount) : '0',
  );
  const [ownerPin, setOwnerPin] = useState('');
  const [riderCode, setRiderCode] = useState(initialRiderCode);

  const packagingPaise = parseRupeesToPaise(packagingRupees);
  const maxOrderDiscountPaise = Math.max(0, subtotalPaise + packagingPaise - clampedLineDiscountPaise);
  const orderDiscountPaise = Math.min(parseRupeesToPaise(discountRupees), maxOrderDiscountPaise);
  const totalDiscountPaise = Math.min(
    clampedLineDiscountPaise + orderDiscountPaise,
    subtotalPaise + packagingPaise,
  );

  const totals = calculateOrderTotals({
    subtotalPaise,
    packagingPaise,
    discountPaise: totalDiscountPaise,
    gstLiability,
    gstEnabled,
  });

  const [tenderTab, setTenderTab] = useState<TenderTab>('CASH');
  const [cashTenderedRupees, setCashTenderedRupees] = useState(() =>
    formatPaiseToInput(totals.totalPaise),
  );
  const [splitMethod1, setSplitMethod1] = useState<SplitMethod>('CASH');
  const [splitMethod2, setSplitMethod2] = useState<SplitMethod>('UPI');
  const [splitAmount1Rupees, setSplitAmount1Rupees] = useState(() =>
    formatPaiseToInput(Math.floor(totals.totalPaise / 200) * 100),
  );
  const [splitAmount2Rupees, setSplitAmount2Rupees] = useState(() => {
    const p1 = Math.floor(totals.totalPaise / 200) * 100;
    return formatPaiseToInput(totals.totalPaise - p1);
  });
  const [paymentRef, setPaymentRef] = useState('');

  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerFoundHint, setCustomerFoundHint] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isSubmittingRef = useRef(false);
  const prevIsOpenRef = useRef(false);
  const cashEditedRef = useRef(false);
  const autoFilledNameRef = useRef(false);
  const lastAutoFilledPhoneRef = useRef<string | null>(null);
  const prevTotalForSplitRef = useRef<number | null>(null);
  const splitAmount1Ref = useRef(splitAmount1Rupees);
  splitAmount1Ref.current = splitAmount1Rupees;
  const dialogRef = useRef<HTMLDivElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);
  const riderInputRef = useRef<HTMLInputElement>(null);
  const ownerPinInputRef = useRef<HTMLInputElement>(null);

  const needsOwnerPinForDiscount =
    totalDiscountPaise > 0 &&
    (orderDiscountPaise > clampedInitialOrderDiscount || !existingDiscountApproved);

  const cashTenderedPaise = parseRupeesToPaise(cashTenderedRupees);
  const changeDuePaise = Math.max(0, cashTenderedPaise - totals.totalPaise);
  const splitPart1Paise = parseRupeesToPaise(splitAmount1Rupees);
  const splitPart2Paise = parseRupeesToPaise(splitAmount2Rupees);
  const splitSumPaise = splitPart1Paise + splitPart2Paise;
  const isSplitValid =
    splitMethod1 !== splitMethod2 && splitSumPaise === totals.totalPaise;

  // Reset all state cleanly only when the modal opens (false -> true or mount with isOpen=true)
  useEffect(() => {
    if (!isOpen) {
      prevIsOpenRef.current = false;
      return;
    }
    if (prevIsOpenRef.current) return;
    prevIsOpenRef.current = true;

    const initPkg = Math.max(0, Math.round(initialPackagingPaise));
    const initLineDisc = Math.max(0, Math.round(lineDiscountPaise));
    const initOrderDisc = Math.min(
      Math.max(0, Math.round(initialDiscountPaise)),
      Math.max(0, subtotalPaise + initPkg - initLineDisc),
    );
    const initTotal = calculateOrderTotals({
      subtotalPaise,
      packagingPaise: initPkg,
      discountPaise: Math.min(initLineDisc + initOrderDisc, subtotalPaise + initPkg),
      gstLiability,
      gstEnabled,
    }).totalPaise;
    const halfRoundedPaise = Math.floor(initTotal / 200) * 100;

    isSubmittingRef.current = false;
    cashEditedRef.current = false;
    autoFilledNameRef.current = false;
    lastAutoFilledPhoneRef.current = null;
    setSubmitting(false);
    onSubmittingChange?.(false);
    setError(null);
    setPhoneError(null);
    setPackagingRupees(initPkg > 0 ? formatPaiseToInput(initPkg) : '0');
    setDiscountRupees(initOrderDisc > 0 ? formatPaiseToInput(initOrderDisc) : '0');
    setOwnerPin('');
    setRiderCode(initialRiderCode);
    setTenderTab('CASH');
    setCashTenderedRupees(formatPaiseToInput(initTotal));
    setSplitMethod1('CASH');
    setSplitMethod2('UPI');
    prevTotalForSplitRef.current = initTotal;
    setSplitAmount1Rupees(formatPaiseToInput(halfRoundedPaise));
    setSplitAmount2Rupees(formatPaiseToInput(Math.max(0, initTotal - halfRoundedPaise)));
    setPaymentRef('');
    setCustomerPhone('');
    setCustomerName('');
    setCustomerFoundHint(null);

    if (isAggregator) {
      if (!initialRiderCode.trim()) {
        riderInputRef.current?.focus();
      } else {
        dialogRef.current?.focus();
      }
    } else {
      cashInputRef.current?.focus();
      cashInputRef.current?.select();
    }
  }, [
    isOpen,
    isAggregator,
    subtotalPaise,
    initialPackagingPaise,
    initialDiscountPaise,
    lineDiscountPaise,
    initialRiderCode,
    gstLiability,
    gstEnabled,
    onSubmittingChange,
  ]);

  useEffect(() => {
    if (!isOpen || cashEditedRef.current) return;
    setCashTenderedRupees(formatPaiseToInput(totals.totalPaise));
  }, [isOpen, totals.totalPaise]);

  useEffect(() => {
    if (!isOpen) {
      prevTotalForSplitRef.current = null;
      return;
    }
    if (prevTotalForSplitRef.current === totals.totalPaise) return;
    prevTotalForSplitRef.current = totals.totalPaise;
    const currentPart1 = parseRupeesToPaise(splitAmount1Ref.current);
    const clampedPart1 = Math.min(currentPart1, totals.totalPaise);
    setSplitAmount1Rupees(formatPaiseToInput(clampedPart1));
    setSplitAmount2Rupees(formatPaiseToInput(Math.max(0, totals.totalPaise - clampedPart1)));
  }, [isOpen, totals.totalPaise]);

  useEffect(() => {
    if (tenderTab === 'CASH' && isOpen && !isAggregator) {
      cashInputRef.current?.focus();
      cashInputRef.current?.select();
    }
  }, [tenderTab, isOpen, isAggregator]);

  useEffect(() => {
    const normalized = normalizeIndianPhone(customerPhone);
    if (!normalized) {
      setCustomerFoundHint(null);
      return;
    }
    let cancelled = false;
    void window.posApi
      .lookupCustomerByPhone(normalized)
      .then((customer) => {
        if (cancelled) return;
        if (customer) {
          setCustomerFoundHint(`Returning guest (${customer.phone_e164})`);
          if (customer.name) {
            setCustomerName((prev) => {
              if (prev.trim() && !autoFilledNameRef.current) return prev;
              autoFilledNameRef.current = true;
              lastAutoFilledPhoneRef.current = normalized;
              return customer.name ?? '';
            });
          }
        } else {
          setCustomerFoundHint(`WhatsApp PDF queued to ${normalized}`);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [customerPhone]);

  function handlePackagingChange(raw: string) {
    setError(null);
    const clean = sanitizeNonNegativeRupees(raw);
    setPackagingRupees(clean);
    const nextPkg = parseRupeesToPaise(clean);
    const nextMaxDisc = Math.max(0, subtotalPaise + nextPkg - clampedLineDiscountPaise);
    if (parseRupeesToPaise(discountRupees) > nextMaxDisc) {
      setDiscountRupees(formatPaiseToInput(nextMaxDisc));
    }
  }

  function handleDiscountChange(raw: string) {
    setError(null);
    const clean = sanitizeNonNegativeRupees(raw);
    if (!clean) {
      setDiscountRupees('');
      return;
    }
    const parsed = parseRupeesToPaise(clean);
    if (parsed > maxOrderDiscountPaise) {
      setDiscountRupees(formatPaiseToInput(maxOrderDiscountPaise));
      return;
    }
    setDiscountRupees(clean);
  }

  function handleCashTenderedChange(raw: string) {
    setError(null);
    cashEditedRef.current = true;
    setCashTenderedRupees(sanitizeNonNegativeRupees(raw));
  }

  function handleSplitAmount1Change(raw: string) {
    const clean = sanitizeNonNegativeRupees(raw);
    const p1 = Math.min(parseRupeesToPaise(clean), totals.totalPaise);
    setSplitAmount1Rupees(clean === '' ? '' : p1 !== parseRupeesToPaise(clean) ? formatPaiseToInput(p1) : clean);
    setSplitAmount2Rupees(formatPaiseToInput(Math.max(0, totals.totalPaise - p1)));
  }

  function handleSplitAmount2Change(raw: string) {
    const clean = sanitizeNonNegativeRupees(raw);
    const p2 = Math.min(parseRupeesToPaise(clean), totals.totalPaise);
    setSplitAmount2Rupees(clean === '' ? '' : p2 !== parseRupeesToPaise(clean) ? formatPaiseToInput(p2) : clean);
    setSplitAmount1Rupees(formatPaiseToInput(Math.max(0, totals.totalPaise - p2)));
  }

  function handleSplitMethod1Change(next: SplitMethod) {
    if (next === splitMethod2) {
      setSplitMethod2(splitMethod1);
    }
    setSplitMethod1(next);
  }

  function handleSplitMethod2Change(next: SplitMethod) {
    if (next === splitMethod1) {
      setSplitMethod1(splitMethod2);
    }
    setSplitMethod2(next);
  }

  function handlePhoneChange(nextPhone: string) {
    setCustomerPhone(nextPhone);
    setPhoneError(null);
    if (autoFilledNameRef.current || lastAutoFilledPhoneRef.current !== null) {
      setCustomerName('');
      autoFilledNameRef.current = false;
      lastAutoFilledPhoneRef.current = null;
    }
  }

  function handleClose() {
    if (isSubmittingRef.current || submitting) return;
    onCancel();
  }

  async function handleConfirmSettle() {
    if (isSubmittingRef.current) return;
    setError(null);
    setPhoneError(null);

    if (needsOwnerPinForDiscount && !ownerPin.trim()) {
      setError('Owner PIN is required to approve a discount.');
      ownerPinInputRef.current?.focus();
      return;
    }
    if (needsOwnerPinForDiscount && ownerPin.trim().length !== 4) {
      setError('Enter 4 digits for Owner PIN.');
      ownerPinInputRef.current?.focus();
      return;
    }

    if (isAggregator) {
      const code = riderCode.trim();
      if (!/^\d{4}$/.test(code)) {
        setError('A 4-digit Pickup Code is required for Swiggy/Zomato orders.');
        riderInputRef.current?.focus();
        return;
      }
      isSubmittingRef.current = true;
      setSubmitting(true);
      onSubmittingChange?.(true);
      try {
        await onConfirmSettle({
          packagingPaise,
          discountPaise: orderDiscountPaise,
          ownerPin: needsOwnerPinForDiscount ? ownerPin.trim() : undefined,
          payments: [
            {
              method: 'AGGREGATOR_PAYOUT',
              amountPaise: totals.totalPaise,
              reference: code,
            },
          ],
          customerPhone: null,
          customerName: null,
          externalAggregatorId: code,
        });
      } catch (err) {
        setError(humanizePosError(err, 'Settlement failed'));
        if (isPinError(err)) {
          setOwnerPin('');
          ownerPinInputRef.current?.focus();
        }
        isSubmittingRef.current = false;
        setSubmitting(false);
        onSubmittingChange?.(false);
      }
      return;
    }

    const trimmedPhone = customerPhone.trim();
    let normalizedPhone: string | null = null;
    if (trimmedPhone) {
      normalizedPhone = normalizeIndianPhone(trimmedPhone);
      if (!normalizedPhone) {
        setPhoneError('Enter a valid 10-digit Indian mobile number (starts with 6–9).');
        setError('Invalid customer phone number.');
        return;
      }
    }

    let payments: PaymentInputDto[] = [];
    const trimmedRef = paymentRef.trim() || null;

    if (tenderTab === 'CASH') {
      if (cashTenderedPaise < totals.totalPaise) {
        setError('Amount received must cover Total Payable.');
        cashInputRef.current?.focus();
        cashInputRef.current?.select();
        return;
      }
      payments = [
        {
          method: 'CASH',
          amountPaise: totals.totalPaise,
          cashTenderedPaise,
        },
      ];
    } else if (tenderTab === 'UPI') {
      payments = [
        {
          method: 'UPI',
          amountPaise: totals.totalPaise,
          reference: trimmedRef,
        },
      ];
    } else if (tenderTab === 'CARD') {
      payments = [
        {
          method: 'CARD',
          amountPaise: totals.totalPaise,
          reference: trimmedRef,
        },
      ];
    } else {
      if (splitMethod1 === splitMethod2) {
        setError('Select two different payment methods for a split payment.');
        return;
      }
      if (splitPart1Paise + splitPart2Paise !== totals.totalPaise) {
        setError(
          `Split amounts must equal Total Payable (${formatCurrency(totals.totalPaise, UI_CURRENCY)}).`,
        );
        return;
      }
      const rows: Array<{ method: SplitMethod; amountPaise: number }> = [
        { method: splitMethod1, amountPaise: splitPart1Paise },
        { method: splitMethod2, amountPaise: splitPart2Paise },
      ];
      const nonZeroRows = rows.filter((r) => r.amountPaise > 0);
      const effectiveRows = nonZeroRows.length > 0 ? nonZeroRows : [rows[0]];
      payments = effectiveRows.map((row) =>
        row.method === 'CASH'
          ? { method: 'CASH', amountPaise: row.amountPaise, cashTenderedPaise: row.amountPaise }
          : { method: row.method, amountPaise: row.amountPaise, reference: trimmedRef },
      );
    }

    isSubmittingRef.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    try {
      await onConfirmSettle({
        packagingPaise,
        discountPaise: orderDiscountPaise,
        ownerPin: needsOwnerPinForDiscount ? ownerPin.trim() : undefined,
        payments,
        customerPhone: normalizedPhone,
        customerName: customerName.trim() || null,
        externalAggregatorId: null,
      });
    } catch (err) {
      const msg = humanizePosError(err, 'Settlement failed');
      setError(msg);
      if (isPinError(err)) {
        setOwnerPin('');
        ownerPinInputRef.current?.focus();
      }
      isSubmittingRef.current = false;
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  }

  const handleConfirmSettleRef = useRef(handleConfirmSettle);
  handleConfirmSettleRef.current = handleConfirmSettle;

  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useDialogFocusTrap(dialogRef, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      const targetNode = e.target instanceof Node ? e.target : null;
      const targetEl = e.target instanceof Element ? e.target : null;
      const insideThisDialog = Boolean(targetNode && dialogRef.current?.contains(targetNode));
      const insideOtherDialog = Boolean(
        targetEl?.closest('[role="dialog"]') && !insideThisDialog,
      );
      if (insideOtherDialog) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseRef.current();
        return;
      }
      if (e.key !== 'Enter') return;
      if (
        targetEl instanceof HTMLButtonElement ||
        targetEl instanceof HTMLTextAreaElement ||
        targetEl instanceof HTMLAnchorElement ||
        targetEl instanceof HTMLSelectElement ||
        Boolean(targetEl?.closest('button, textarea, a, select'))
      ) {
        return;
      }
      e.preventDefault();
      void handleConfirmSettleRef.current();
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  const channelLabel = formatChannelLabel(channel, tableNumber);
  const splitDeltaPaise = totals.totalPaise - splitSumPaise;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 p-4 backdrop-blur-[1px]">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Checkout"
        className="w-full max-w-2xl rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-6 text-[#2B1E16] shadow-[0_12px_32px_rgba(43,30,22,0.16)] max-h-[90vh] overflow-y-auto focus:outline-none"
      >
        {/* Header with unmistakable Total Payable */}
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E3D7C5] mb-5">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-[#2B1E16]">
                Checkout — {channelLabel}
              </h2>
              {isAggregator && (
                <span className="rounded-full bg-[#F3EADA] border border-[#E3D7C5] px-2.5 py-0.5 text-[11px] font-semibold text-[#6E5A4B]">
                  0% GST (Sec 9(5))
                </span>
              )}
            </div>
            <p className="text-xs text-[#6E5A4B] mt-0.5">
              {isAggregator
                ? 'Platform collects & remits GST under Sec 9(5)'
                : gstEnabled
                  ? '5% GST inclusive (2.5% CGST + 2.5% SGST)'
                  : 'GST disabled (Non-GST Bill)'}
            </p>
          </div>

          <div className="flex items-start gap-4">
            <div className="text-right">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6E5A4B]">
                Total Payable
              </div>
              <div className="text-3xl font-extrabold text-[#2B1E16] tabular-nums leading-tight">
                {formatCurrency(totals.totalPaise, UI_CURRENCY)}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close checkout"
              disabled={submitting}
              onClick={handleClose}
              className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-1.5 text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16] disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Left: Summary, Adjustments & Customer */}
          <div className="space-y-4">
            <div className="rounded-xl border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-2.5 text-sm">
              <div className="flex justify-between text-[#2B1E16]">
                <span>Subtotal</span>
                <span className="font-semibold tabular-nums">
                  {formatCurrency(subtotalPaise, UI_CURRENCY)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="checkout-packaging" className="text-[#6E5A4B]">
                  Packaging ({UI_CURRENCY})
                </label>
                <input
                  id="checkout-packaging"
                  type="text"
                  inputMode="decimal"
                  value={packagingRupees}
                  onChange={(e) => handlePackagingChange(e.target.value)}
                  onBlur={() => handlePackagingChange(normalizeDecimalRupeesOnBlur(packagingRupees))}
                  className="w-24 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-1 text-right text-sm font-medium text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              {clampedLineDiscountPaise > 0 && (
                <div className="flex justify-between text-xs text-[#2E7D4F]">
                  <span>Line Discounts</span>
                  <span className="font-semibold tabular-nums">
                    -{formatCurrency(clampedLineDiscountPaise, UI_CURRENCY)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="checkout-discount" className="text-[#6E5A4B]">
                  Order Discount ({UI_CURRENCY})
                </label>
                <input
                  id="checkout-discount"
                  type="text"
                  inputMode="decimal"
                  value={discountRupees}
                  onChange={(e) => handleDiscountChange(e.target.value)}
                  onBlur={() => handleDiscountChange(normalizeDecimalRupeesOnBlur(discountRupees))}
                  className="w-24 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-1 text-right text-sm font-medium text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                />
              </div>

              {needsOwnerPinForDiscount && (
                <div className="pt-1">
                  <label
                    htmlFor="checkout-owner-pin"
                    className="block text-xs font-semibold text-[#D98A1F] mb-1"
                  >
                    Owner PIN (Required for Discount)
                  </label>
                  <input
                    ref={ownerPinInputRef}
                    id="checkout-owner-pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={4}
                    value={ownerPin}
                    onChange={(e) => {
                      setError(null);
                      setOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                    }}
                    onPaste={(e) => {
                      e.preventDefault();
                      const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                      if (res.ok) {
                        setOwnerPin(res.value);
                        setError(null);
                      } else {
                        setError(res.error);
                      }
                    }}
                    placeholder="Enter 4-digit Owner PIN"
                    className={`w-full rounded-lg border bg-[#FFFFFF] px-3 py-1.5 text-sm text-[#2B1E16] focus:outline-none ${
                      error && ownerPin.trim().length !== 4
                        ? 'border-[#C62828]'
                        : 'border-[#D98A1F]'
                    }`}
                  />
                </div>
              )}

              <div className="border-t border-[#E3D7C5] pt-2.5 space-y-1 text-xs text-[#6E5A4B]">
                {!isAggregator ? (
                  gstEnabled ? (
                    <>
                      <div className="flex justify-between">
                        <span>Taxable Value</span>
                        <span className="tabular-nums">
                          {formatCurrency(totals.taxablePaise, UI_CURRENCY)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>CGST (2.5%)</span>
                        <span className="tabular-nums">
                          {formatCurrency(totals.cgstPaise, UI_CURRENCY)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>SGST (2.5%)</span>
                        <span className="tabular-nums">
                          {formatCurrency(totals.sgstPaise, UI_CURRENCY)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="flex justify-between font-medium text-[#6E5A4B]">
                      <span>GST</span>
                      <span className="tabular-nums">Not Applicable</span>
                    </div>
                  )
                ) : (
                  <div className="flex justify-between font-medium text-[#2B1E16]">
                    <span>Restaurant GST</span>
                    <span className="tabular-nums">0% GST (Sec 9(5))</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Round-Off</span>
                  <span className="tabular-nums">
                    {formatCurrency(totals.roundOffPaise, UI_CURRENCY)}
                  </span>
                </div>
              </div>

              <div className="border-t border-[#E3D7C5] pt-2.5 flex justify-between text-base font-bold text-[#2B1E16]">
                <span>Total Payable</span>
                <span className="tabular-nums">{formatCurrency(totals.totalPaise, UI_CURRENCY)}</span>
              </div>
            </div>

            {!isAggregator && (
              <div className="rounded-xl border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-[#6E5A4B]">
                  Customer WhatsApp Receipt (Optional)
                </p>
                <div>
                  <label htmlFor="checkout-phone" className="block text-xs text-[#6E5A4B] mb-1">
                    Customer Phone
                  </label>
                  <input
                    id="checkout-phone"
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => handlePhoneChange(e.target.value)}
                    onBlur={() => {
                      if (customerPhone.trim() && !normalizeIndianPhone(customerPhone.trim())) {
                        setPhoneError('Enter a valid 10-digit Indian mobile number (starts with 6–9).');
                      }
                    }}
                    placeholder="10-digit mobile (e.g. 9876543210)"
                    className={`w-full rounded-lg border bg-[#FFFFFF] px-3 py-1.5 text-sm text-[#2B1E16] tabular-nums focus:outline-none ${
                      phoneError
                        ? 'border-[#C62828]'
                        : 'border-[#E3D7C5] focus:border-[#D98A1F]'
                    }`}
                  />
                  {phoneError && (
                    <p className="text-[11px] font-medium text-[#C62828] mt-1">{phoneError}</p>
                  )}
                  {!phoneError && customerFoundHint && (
                    <p className="text-[11px] font-medium text-[#2E7D4F] mt-1">
                      {customerFoundHint}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="checkout-cust-name" className="block text-xs text-[#6E5A4B] mb-1">
                    Customer Name
                  </label>
                  <input
                    id="checkout-cust-name"
                    type="text"
                    value={customerName}
                    onChange={(e) => {
                      autoFilledNameRef.current = false;
                      setCustomerName(e.target.value);
                    }}
                    placeholder="Optional guest name"
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1.5 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Right: Payment Tender */}
          <div className="flex flex-col justify-between gap-4">
            {isAggregator ? (
              <div className="rounded-xl border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#D98A1F]">
                    {channelLabel} Order
                  </span>
                  <span className="rounded-full bg-[#FFFFFF] border border-[#E3D7C5] px-2.5 py-0.5 text-[11px] font-semibold text-[#6E5A4B]">
                    0% GST (Sec 9(5))
                  </span>
                </div>

                <div>
                  <label htmlFor="checkout-rider-code" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                    4-Digit Pickup Code
                  </label>
                  <input
                    ref={riderInputRef}
                    id="checkout-rider-code"
                    type="text"
                    inputMode="numeric"
                    value={riderCode}
                    onChange={(e) => {
                      setError(null);
                      setRiderCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                    }}
                    placeholder="e.g. 4829"
                    className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2.5 text-xl font-bold tracking-widest text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                  />
                </div>

                <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2.5 flex items-center justify-between text-xs">
                  <span className="text-[#6E5A4B]">Platform Payout</span>
                  <span className="font-bold text-[#2B1E16] tabular-nums">
                    {formatCurrency(totals.totalPaise, UI_CURRENCY)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-4">
                <div role="tablist" aria-label="Payment Method" className="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tenderTab === 'CASH'}
                    onClick={() => {
                      setError(null);
                      setTenderTab('CASH');
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 border transition ${
                      tenderTab === 'CASH'
                        ? 'border-[#D98A1F] bg-[#D98A1F] text-[#2B1E16] shadow-sm'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA]'
                    }`}
                  >
                    <Banknote className="w-3.5 h-3.5" /> Cash
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tenderTab === 'UPI'}
                    onClick={() => {
                      setError(null);
                      setTenderTab('UPI');
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 border transition ${
                      tenderTab === 'UPI'
                        ? 'border-[#D98A1F] bg-[#D98A1F] text-[#2B1E16] shadow-sm'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA]'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" /> UPI
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tenderTab === 'CARD'}
                    onClick={() => {
                      setError(null);
                      setTenderTab('CARD');
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 border transition ${
                      tenderTab === 'CARD'
                        ? 'border-[#D98A1F] bg-[#D98A1F] text-[#2B1E16] shadow-sm'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA]'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" /> Card
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tenderTab === 'SPLIT'}
                    onClick={() => {
                      setError(null);
                      setTenderTab('SPLIT');
                    }}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 border transition ${
                      tenderTab === 'SPLIT'
                        ? 'border-[#D98A1F] bg-[#D98A1F] text-[#2B1E16] shadow-sm'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA]'
                    }`}
                  >
                    <Split className="w-3.5 h-3.5" /> Split
                  </button>
                </div>

                {tenderTab === 'CASH' && (
                  <div className="space-y-3">
                    <div>
                      <label htmlFor="cash-tendered" className="block text-xs font-medium text-[#6E5A4B] mb-1">
                        Amount Received ({UI_CURRENCY})
                      </label>
                      <input
                        ref={cashInputRef}
                        id="cash-tendered"
                        type="text"
                        inputMode="decimal"
                        value={cashTenderedRupees}
                        onChange={(e) => handleCashTenderedChange(e.target.value)}
                        className={`w-full rounded-lg border bg-[#FFFFFF] px-3 py-2 text-lg font-bold text-[#2B1E16] tabular-nums focus:outline-none ${
                          cashTenderedPaise < totals.totalPaise
                            ? 'border-[#C62828] focus:border-[#C62828]'
                            : 'border-[#E3D7C5] focus:border-[#D98A1F]'
                        }`}
                      />
                    </div>

                    <div className="grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          cashEditedRef.current = false;
                          setCashTenderedRupees(formatPaiseToInput(totals.totalPaise));
                        }}
                        className="px-2 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] transition"
                      >
                        Exact
                      </button>
                      {CASH_DENOMINATIONS.map((denom) => (
                        <button
                          key={denom}
                          type="button"
                          onClick={() => {
                            cashEditedRef.current = true;
                            setCashTenderedRupees(String(denom));
                          }}
                          className="px-2 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] tabular-nums transition"
                        >
                          {UI_CURRENCY}{denom}
                        </button>
                      ))}
                    </div>

                    <div
                      data-testid="change-due"
                      className={`rounded-lg border px-3 py-2.5 text-sm font-bold flex items-center justify-between ${
                        cashTenderedPaise < totals.totalPaise
                          ? 'border-[#C62828]/30 bg-[#C62828]/10 text-[#C62828]'
                          : 'border-[#2E7D4F]/30 bg-[#2E7D4F]/10 text-[#2E7D4F]'
                      }`}
                    >
                      <span>
                        {cashTenderedPaise < totals.totalPaise
                          ? 'Balance Still Due'
                          : 'Change to Return'}
                      </span>
                      <span className="tabular-nums">
                        {formatCurrency(
                          cashTenderedPaise < totals.totalPaise
                            ? totals.totalPaise - cashTenderedPaise
                            : changeDuePaise,
                          UI_CURRENCY,
                        )}
                      </span>
                    </div>
                  </div>
                )}

                {tenderTab === 'UPI' && (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-3 text-xs text-[#2B1E16]">
                      Confirm payment of{' '}
                      <span className="font-bold tabular-nums">
                        {formatCurrency(totals.totalPaise, UI_CURRENCY)}
                      </span>{' '}
                      received on the counter UPI standee.
                    </div>
                    <div>
                      <label htmlFor="upi-ref" className="block text-xs text-[#6E5A4B] mb-1">
                        UPI UTR / Reference (Optional)
                      </label>
                      <input
                        id="upi-ref"
                        type="text"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder="Last 4–6 digits or UTR"
                        className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {tenderTab === 'CARD' && (
                  <div className="space-y-3">
                    <div className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-3 text-xs text-[#2B1E16]">
                      Swipe or tap card on terminal for{' '}
                      <span className="font-bold tabular-nums">
                        {formatCurrency(totals.totalPaise, UI_CURRENCY)}
                      </span>
                      , then confirm.
                    </div>
                    <div>
                      <label htmlFor="card-ref" className="block text-xs text-[#6E5A4B] mb-1">
                        Approval Code / Last 4 Digits (Optional)
                      </label>
                      <input
                        id="card-ref"
                        type="text"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder="e.g. Auth # or last 4 digits"
                        className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {tenderTab === 'SPLIT' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-[1fr_110px] gap-2 items-end">
                      <div>
                        <label htmlFor="split-method-1" className="block text-xs text-[#6E5A4B] mb-1">
                          First Tender
                        </label>
                        <select
                          id="split-method-1"
                          value={splitMethod1}
                          onChange={(e) => handleSplitMethod1Change(e.target.value as SplitMethod)}
                          className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-2 text-sm font-semibold text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                        >
                          {SPLIT_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {formatMethodLabel(m)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="split-amount-1" className="block text-xs text-[#6E5A4B] mb-1">
                          Amount ({UI_CURRENCY})
                        </label>
                        <input
                          id="split-amount-1"
                          type="text"
                          inputMode="decimal"
                          value={splitAmount1Rupees}
                          onChange={(e) => handleSplitAmount1Change(e.target.value)}
                          className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-2 text-right text-sm font-bold text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-[1fr_110px] gap-2 items-end">
                      <div>
                        <label htmlFor="split-method-2" className="block text-xs text-[#6E5A4B] mb-1">
                          Second Tender
                        </label>
                        <select
                          id="split-method-2"
                          value={splitMethod2}
                          onChange={(e) => handleSplitMethod2Change(e.target.value as SplitMethod)}
                          className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-2 text-sm font-semibold text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                        >
                          {SPLIT_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {formatMethodLabel(m)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="split-amount-2" className="block text-xs text-[#6E5A4B] mb-1">
                          Amount ({UI_CURRENCY})
                        </label>
                        <input
                          id="split-amount-2"
                          type="text"
                          inputMode="decimal"
                          value={splitAmount2Rupees}
                          onChange={(e) => handleSplitAmount2Change(e.target.value)}
                          className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-2 text-right text-sm font-bold text-[#2B1E16] tabular-nums focus:border-[#D98A1F] focus:outline-none"
                        />
                      </div>
                    </div>

                    {(splitMethod1 !== 'CASH' || splitMethod2 !== 'CASH') && (
                      <div>
                        <label htmlFor="split-ref" className="block text-xs text-[#6E5A4B] mb-1">
                          UPI / Card Reference (Optional)
                        </label>
                        <input
                          id="split-ref"
                          type="text"
                          value={paymentRef}
                          onChange={(e) => setPaymentRef(e.target.value)}
                          placeholder="Optional UTR or card auth #"
                          className="w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-1.5 text-sm text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                        />
                      </div>
                    )}

                    <div
                      className={`rounded-lg border px-3 py-2 text-xs font-semibold flex items-center justify-between ${
                        isSplitValid
                          ? 'border-[#2E7D4F]/30 bg-[#2E7D4F]/10 text-[#2E7D4F]'
                          : 'border-[#C62828]/30 bg-[#C62828]/10 text-[#C62828]'
                      }`}
                    >
                      <span>
                        {splitMethod1 === splitMethod2
                          ? 'Choose two distinct methods'
                          : splitDeltaPaise === 0
                            ? 'Split matches Total Payable'
                            : splitDeltaPaise > 0
                              ? 'Remaining to Allocate'
                              : 'Over Allocated by'}
                      </span>
                      <span className="tabular-nums">
                        {formatCurrency(Math.abs(splitDeltaPaise), UI_CURRENCY)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3">
              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs font-medium text-[#C62828]"
                >
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={submitting}
                  className="px-4 py-2.5 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] active:translate-y-[1px] text-xs font-semibold text-[#2B1E16] disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting || (!isAggregator && tenderTab === 'SPLIT' && !isSplitValid)}
                  onClick={() => void handleConfirmSettle()}
                  className="px-5 py-2.5 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] active:translate-y-[1px] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5 transition"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {submitting
                    ? 'Settling...'
                    : isAggregator
                      ? 'Confirm & Print Aggregator Slip'
                      : 'Confirm & Print'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
