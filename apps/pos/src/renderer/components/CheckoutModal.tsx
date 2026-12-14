import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Smartphone, Wallet, X } from 'lucide-react';
import {
  calculateOrderTotals,
  formatCurrency,
  normalizeIndianPhone,
  type Channel,
  type GstLiability,
} from '@retro/shared';
import type { PaymentInputDto } from '../../shared/posApi';

type TenderTab = 'CASH' | 'UPI' | 'SPLIT';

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
  currencySymbol: string;
  subtotalPaise: number;
  initialPackagingPaise: number;
  initialDiscountPaise: number;
  existingDiscountApproved: boolean;
  initialRiderCode: string;
  tableNumber: string | null;
  onCancel: () => void;
  onConfirmSettle: (payload: CheckoutConfirmPayload) => Promise<void>;
  onSubmittingChange?: (submitting: boolean) => void;
}

const CASH_DENOMINATIONS = [100, 200, 500, 1000, 2000] as const;

function parseRupeesToPaise(raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

function formatPaiseToInput(paise: number): string {
  if (paise <= 0) return '0';
  const rupees = paise / 100;
  return Number.isInteger(rupees) ? String(rupees) : rupees.toFixed(2);
}

export function CheckoutModal({
  isOpen = true,
  channel,
  currencySymbol,
  subtotalPaise,
  initialPackagingPaise,
  initialDiscountPaise,
  existingDiscountApproved,
  initialRiderCode,
  tableNumber,
  onCancel,
  onConfirmSettle,
  onSubmittingChange,
}: CheckoutModalProps) {
  const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
  const gstLiability: GstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';

  const [packagingRupees, setPackagingRupees] = useState(() =>
    initialPackagingPaise > 0 ? formatPaiseToInput(initialPackagingPaise) : '0',
  );
  const [discountRupees, setDiscountRupees] = useState(() =>
    initialDiscountPaise > 0 ? formatPaiseToInput(initialDiscountPaise) : '0',
  );
  const [ownerPin, setOwnerPin] = useState('');
  const [riderCode, setRiderCode] = useState(initialRiderCode);

  const packagingPaise = parseRupeesToPaise(packagingRupees);
  const discountPaise = parseRupeesToPaise(discountRupees);
  const totals = calculateOrderTotals({
    subtotalPaise,
    packagingPaise,
    discountPaise,
    gstLiability,
  });

  const [tenderTab, setTenderTab] = useState<TenderTab>('CASH');
  const [cashTenderedRupees, setCashTenderedRupees] = useState(() =>
    formatPaiseToInput(totals.totalPaise),
  );
  const [splitCashRupees, setSplitCashRupees] = useState(() =>
    formatPaiseToInput(Math.floor(totals.totalPaise / 200) * 100),
  );
  const [splitUpiRupees, setSplitUpiRupees] = useState(() => {
    const c = Math.floor(totals.totalPaise / 200) * 100;
    return formatPaiseToInput(totals.totalPaise - c);
  });
  const [upiReference, setUpiReference] = useState('');
  const [upiConfirmed, setUpiConfirmed] = useState(true);

  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerFoundHint, setCustomerFoundHint] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const cashEditedRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const needsOwnerPinForDiscount =
    discountPaise > 0 && (discountPaise !== initialDiscountPaise || !existingDiscountApproved);

  const cashTenderedPaise = parseRupeesToPaise(cashTenderedRupees);
  const changeDuePaise = Math.max(0, cashTenderedPaise - totals.totalPaise);

  useEffect(() => {
    if (!isOpen) return;
    cashEditedRef.current = false;
    dialogRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || cashEditedRef.current) return;
    setCashTenderedRupees(formatPaiseToInput(totals.totalPaise));
  }, [isOpen, totals.totalPaise]);

  useEffect(() => {
    const currentCashP = parseRupeesToPaise(splitCashRupees);
    const clampedCashP = Math.min(currentCashP, totals.totalPaise);
    setSplitCashRupees(formatPaiseToInput(clampedCashP));
    setSplitUpiRupees(formatPaiseToInput(Math.max(0, totals.totalPaise - clampedCashP)));
  }, [totals.totalPaise]);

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
            setCustomerName((prev) => (prev.trim() ? prev : customer.name ?? ''));
          }
        } else {
          setCustomerFoundHint(`New WhatsApp receipt: ${normalized}`);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [customerPhone]);

  function handleSplitCashChange(val: string) {
    setSplitCashRupees(val);
    const cashP = parseRupeesToPaise(val);
    const remP = Math.max(0, totals.totalPaise - cashP);
    setSplitUpiRupees(formatPaiseToInput(remP));
  }

  function handleSplitUpiChange(val: string) {
    setSplitUpiRupees(val);
    const upiP = parseRupeesToPaise(val);
    const remP = Math.max(0, totals.totalPaise - upiP);
    setSplitCashRupees(formatPaiseToInput(remP));
  }

  function handleClose() {
    if (isSubmittingRef.current || submitting) return;
    onCancel();
  }

  async function handleConfirmSettle() {
    if (isSubmittingRef.current) {
      return;
    }
    setError(null);

    if (needsOwnerPinForDiscount && !ownerPin.trim()) {
      setError('Owner PIN is required to approve a discount.');
      return;
    }

    if (isAggregator) {
      const code = riderCode.trim();
      if (!/^\d{4}$/.test(code)) {
        setError('A 4-digit Rider Pickup Code is required for Swiggy/Zomato orders.');
        return;
      }
      isSubmittingRef.current = true;
      setSubmitting(true);
      onSubmittingChange?.(true);
      try {
        await onConfirmSettle({
          packagingPaise,
          discountPaise,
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
        setError(err instanceof Error ? err.message : 'Settlement failed');
        isSubmittingRef.current = false;
        setSubmitting(false);
        onSubmittingChange?.(false);
      }
      return;
    }

    let payments: PaymentInputDto[] = [];
    if (tenderTab === 'CASH') {
      if (cashTenderedPaise < totals.totalPaise) {
        setError('Cash tendered must be at least the Grand Total.');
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
      if (!upiConfirmed) {
        setError('Please confirm payment received on the physical UPI standee.');
        return;
      }
      payments = [
        {
          method: 'UPI',
          amountPaise: totals.totalPaise,
          reference: upiReference.trim() || null,
        },
      ];
    } else {
      const cashP = parseRupeesToPaise(splitCashRupees);
      const upiP = parseRupeesToPaise(splitUpiRupees);
      if (cashP + upiP !== totals.totalPaise) {
        setError(
          `Split amounts must equal Grand Total (${formatCurrency(totals.totalPaise, currencySymbol)}).`,
        );
        return;
      }
      payments = [
        ...(cashP > 0 ? [{ method: 'CASH' as const, amountPaise: cashP, cashTenderedPaise: cashP }] : []),
        ...(upiP > 0
          ? [{ method: 'UPI' as const, amountPaise: upiP, reference: upiReference.trim() || null }]
          : []),
      ];
    }

    isSubmittingRef.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    try {
      await onConfirmSettle({
        packagingPaise,
        discountPaise,
        ownerPin: needsOwnerPinForDiscount ? ownerPin.trim() : undefined,
        payments,
        customerPhone: customerPhone.trim() || null,
        customerName: customerName.trim() || null,
        externalAggregatorId: null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Settlement failed');
      isSubmittingRef.current = false;
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  }

  const handleConfirmSettleRef = useRef(handleConfirmSettle);
  handleConfirmSettleRef.current = handleConfirmSettle;

  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useEffect(() => {
    if (!isOpen) return;
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const insideThisDialog = Boolean(target && dialogRef.current?.contains(target));
      const insideOtherDialog = Boolean(
        target?.closest?.('[role="dialog"]') && !insideThisDialog,
      );
      if (insideOtherDialog) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        handleCloseRef.current();
        return;
      }
      if (e.key !== 'Enter') return;
      if (
        target instanceof HTMLButtonElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLAnchorElement ||
        Boolean(target?.closest?.('button, textarea, a'))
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Checkout"
        className="w-full max-w-2xl rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl max-h-[92vh] overflow-y-auto focus:outline-none"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
          <div>
            <h2 className="text-lg font-bold text-white">
              Checkout — {channel === 'DINE_IN' && tableNumber ? `Dine-In (${tableNumber})` : channel}
            </h2>
            <p className="text-xs text-slate-400">
              {isAggregator
                ? 'Platform collects & remits GST u/s 9(5)'
                : '5% GST inclusive (2.5% CGST + 2.5% SGST) • Press Enter to settle'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close checkout"
            disabled={submitting}
            onClick={handleClose}
            className="text-slate-400 hover:text-white p-1 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Left: Summary, Adjustments & Customer */}
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2 text-sm">
              <div className="flex justify-between text-slate-300">
                <span>Subtotal</span>
                <span>{formatCurrency(subtotalPaise, currencySymbol)}</span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="checkout-packaging" className="text-slate-300">
                  Packaging (Rs.)
                </label>
                <input
                  id="checkout-packaging"
                  type="number"
                  min="0"
                  step="1"
                  value={packagingRupees}
                  onChange={(e) => setPackagingRupees(e.target.value)}
                  className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-right text-sm text-white"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="checkout-discount" className="text-slate-300">
                  Discount (Rs.)
                </label>
                <input
                  id="checkout-discount"
                  type="number"
                  min="0"
                  step="1"
                  value={discountRupees}
                  onChange={(e) => setDiscountRupees(e.target.value)}
                  className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-right text-sm text-white"
                />
              </div>

              {needsOwnerPinForDiscount && (
                <div className="pt-1">
                  <label
                    htmlFor="checkout-owner-pin"
                    className="block text-xs font-semibold text-amber-400 mb-1"
                  >
                    Owner PIN (Required for Discount)
                  </label>
                  <input
                    id="checkout-owner-pin"
                    type="password"
                    inputMode="numeric"
                    value={ownerPin}
                    onChange={(e) => setOwnerPin(e.target.value)}
                    placeholder="Enter Owner PIN"
                    className="w-full rounded-lg border border-amber-500/60 bg-slate-900 px-3 py-1.5 text-sm text-white"
                  />
                </div>
              )}

              <div className="border-t border-slate-800 pt-2 space-y-1 text-xs text-slate-400">
                {!isAggregator ? (
                  <>
                    <div className="flex justify-between">
                      <span>Taxable Value</span>
                      <span>{formatCurrency(totals.taxablePaise, currencySymbol)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>CGST (2.5%)</span>
                      <span>{formatCurrency(totals.cgstPaise, currencySymbol)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>SGST (2.5%)</span>
                      <span>{formatCurrency(totals.sgstPaise, currencySymbol)}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-sky-300">
                    <span>Restaurant GST</span>
                    <span>{formatCurrency(0, currencySymbol)} (Sec 9(5))</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Round-off</span>
                  <span>{formatCurrency(totals.roundOffPaise, currencySymbol)}</span>
                </div>
              </div>

              <div className="border-t border-slate-700 pt-2 flex justify-between text-base font-bold text-amber-400">
                <span>Grand Total</span>
                <span>{formatCurrency(totals.totalPaise, currencySymbol)}</span>
              </div>
            </div>

            {!isAggregator && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2.5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Customer WhatsApp Receipt (Optional)
                </p>
                <div>
                  <label htmlFor="checkout-phone" className="block text-xs text-slate-300 mb-1">
                    Customer Phone
                  </label>
                  <input
                    id="checkout-phone"
                    type="tel"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="10-digit mobile (e.g. 9876543210)"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                  />
                  {customerFoundHint && (
                    <p className="text-[11px] text-emerald-400 mt-1">{customerFoundHint}</p>
                  )}
                </div>
                <div>
                  <label htmlFor="checkout-cust-name" className="block text-xs text-slate-300 mb-1">
                    Customer Name
                  </label>
                  <input
                    id="checkout-cust-name"
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Optional guest name"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Right: Payment Tender */}
          <div className="space-y-4">
            {isAggregator ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                  {channel} Aggregator Payout
                </p>
                <div>
                  <label htmlFor="checkout-rider-code" className="block text-xs text-slate-300 mb-1">
                    4-Digit Rider Pickup Code
                  </label>
                  <input
                    id="checkout-rider-code"
                    type="text"
                    maxLength={4}
                    inputMode="numeric"
                    value={riderCode}
                    onChange={(e) => setRiderCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="e.g. 4829"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-lg font-bold tracking-widest text-white"
                  />
                </div>
                <p className="text-xs text-slate-400">
                  Settles automatically via Platform Payout ({formatCurrency(totals.totalPaise, currencySymbol)}).
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-4">
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setTenderTab('CASH')}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 border transition ${
                      tenderTab === 'CASH'
                        ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                        : 'border-slate-700 bg-slate-900 text-slate-300'
                    }`}
                  >
                    <Wallet className="w-3.5 h-3.5" /> Cash
                  </button>
                  <button
                    type="button"
                    onClick={() => setTenderTab('UPI')}
                    className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 border transition ${
                      tenderTab === 'UPI'
                        ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                        : 'border-slate-700 bg-slate-900 text-slate-300'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" /> UPI
                  </button>
                  <button
                    type="button"
                    onClick={() => setTenderTab('SPLIT')}
                    className={`py-2 rounded-lg text-xs font-bold border transition ${
                      tenderTab === 'SPLIT'
                        ? 'border-sky-500 bg-sky-500/20 text-sky-300'
                        : 'border-slate-700 bg-slate-900 text-slate-300'
                    }`}
                  >
                    Split
                  </button>
                </div>

                {tenderTab === 'CASH' && (
                  <div className="space-y-3">
                    <div>
                      <label htmlFor="cash-tendered" className="block text-xs text-slate-300 mb-1">
                        Cash Tendered (Rs.)
                      </label>
                      <input
                        id="cash-tendered"
                        type="number"
                        min="0"
                        step="1"
                        value={cashTenderedRupees}
                        onChange={(e) => {
                          cashEditedRef.current = true;
                          setCashTenderedRupees(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-base font-bold text-white"
                      />
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          cashEditedRef.current = false;
                          setCashTenderedRupees(formatPaiseToInput(totals.totalPaise));
                        }}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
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
                          className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
                        >
                          ₹{denom}
                        </button>
                      ))}
                    </div>

                    <div
                      data-testid="change-due"
                      className={`rounded-lg px-3 py-2.5 text-sm font-bold flex items-center justify-between ${
                        cashTenderedPaise < totals.totalPaise
                          ? 'bg-rose-500/15 text-rose-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      <span>
                        {cashTenderedPaise < totals.totalPaise ? 'Short by' : 'Change Due'}
                      </span>
                      <span>
                        {formatCurrency(
                          cashTenderedPaise < totals.totalPaise
                            ? totals.totalPaise - cashTenderedPaise
                            : changeDuePaise,
                          currencySymbol,
                        )}
                      </span>
                    </div>
                  </div>
                )}

                {tenderTab === 'UPI' && (
                  <div className="space-y-3">
                    <label className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={upiConfirmed}
                        onChange={(e) => setUpiConfirmed(e.target.checked)}
                        className="mt-0.5 accent-emerald-500"
                      />
                      <span className="text-xs text-emerald-200">
                        Verified payment received on physical counter UPI standee (
                        {formatCurrency(totals.totalPaise, currencySymbol)}).
                      </span>
                    </label>
                    <div>
                      <label htmlFor="upi-ref" className="block text-xs text-slate-300 mb-1">
                        UPI UTR / Reference (Optional)
                      </label>
                      <input
                        id="upi-ref"
                        type="text"
                        value={upiReference}
                        onChange={(e) => setUpiReference(e.target.value)}
                        placeholder="Last 4-6 digits or UTR"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                      />
                    </div>
                  </div>
                )}

                {tenderTab === 'SPLIT' && (
                  <div className="space-y-3">
                    <div>
                      <label htmlFor="split-cash" className="block text-xs text-slate-300 mb-1">
                        Cash Amount (Rs.)
                      </label>
                      <input
                        id="split-cash"
                        type="number"
                        min="0"
                        step="1"
                        value={splitCashRupees}
                        onChange={(e) => handleSplitCashChange(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-bold text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="split-upi" className="block text-xs text-slate-300 mb-1">
                        UPI Amount (Rs.)
                      </label>
                      <input
                        id="split-upi"
                        type="number"
                        min="0"
                        step="1"
                        value={splitUpiRupees}
                        onChange={(e) => handleSplitUpiChange(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-bold text-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="split-upi-ref" className="block text-xs text-slate-300 mb-1">
                        UPI Reference (Optional)
                      </label>
                      <input
                        id="split-upi-ref"
                        type="text"
                        value={upiReference}
                        onChange={(e) => setUpiReference(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
              >
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={handleClose}
                disabled={submitting}
                className="px-4 py-2.5 rounded-xl border border-slate-700 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Cancel (Esc)
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmSettle()}
                className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-xs font-bold text-slate-950 flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Settling...' : 'Confirm & Settle'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
