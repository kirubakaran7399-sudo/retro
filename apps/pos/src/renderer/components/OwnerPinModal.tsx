import { useCallback, useEffect, useRef, useState } from 'react';
import { Delete, ShieldAlert, X } from 'lucide-react';
import {
  humanizePosError,
  parsePinRateLimitSeconds,
  parseStrict4DigitPinPaste,
  useDialogFocusTrap,
} from '../utils/posUi';

interface OwnerPinModalProps {
  isOpen?: boolean;
  title: string;
  description?: string;
  requireReason?: boolean;
  reasonLabel?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (ownerPin: string, reason: string) => Promise<void> | void;
}

export function OwnerPinModal({
  isOpen = true,
  title,
  description,
  requireReason = false,
  reasonLabel = 'Reason',
  confirmLabel = 'Authorize',
  onCancel,
  onConfirm,
}: OwnerPinModalProps) {
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [isPinFocused, setIsPinFocused] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const pinRef = useRef('');
  const reasonRef = useRef('');
  const submittingRef = useRef(false);
  const cooldownSecondsRef = useRef(0);
  const needsFocusRestoreRef = useRef(false);
  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const reasonInputRef = useRef<HTMLInputElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;

  const isLocked = submitting || cooldownSeconds > 0;
  const cooldownActive = cooldownSeconds > 0;

  useEffect(() => {
    if (!isOpen || !cooldownActive) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        const next = prev <= 1 ? 0 : prev - 1;
        cooldownSecondsRef.current = next;
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, cooldownActive]);

  useEffect(() => {
    if (!isOpen || submitting || cooldownSeconds > 0 || !needsFocusRestoreRef.current) return;
    needsFocusRestoreRef.current = false;
    const rafId = requestAnimationFrame(() => {
      pinInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, submitting, cooldownSeconds]);

  const setPinSync = useCallback((next: string) => {
    pinRef.current = next;
    setPin(next);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    pinRef.current = '';
    reasonRef.current = '';
    submittingRef.current = false;
    cooldownSecondsRef.current = 0;
    needsFocusRestoreRef.current = false;
    setPin('');
    setReason('');
    setError(null);
    setSubmitting(false);
    setCooldownSeconds(0);
    if (requireReason) {
      reasonInputRef.current?.focus();
    } else {
      pinInputRef.current?.focus();
    }
  }, [isOpen, requireReason]);

  const handlePasteText = useCallback(
    (rawText: string) => {
      if (submittingRef.current || cooldownSecondsRef.current > 0) return;
      const res = parseStrict4DigitPinPaste(rawText);
      if (res.ok) {
        setError(null);
        setPinSync(res.value);
      } else {
        setError(res.error);
      }
    },
    [setPinSync],
  );

  const executeSubmit = useCallback(async () => {
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    const trimmedReason = reasonRef.current.trim();
    const candidatePin = pinRef.current.trim();

    if (requireReason && !trimmedReason) {
      setError(`${reasonLabel} is required.`);
      return;
    }
    if (!candidatePin) {
      setError('Owner PIN is required.');
      return;
    }
    if (candidatePin.length !== 4) {
      setError('Enter 4 digits.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirmRef.current(candidatePin, trimmedReason);
    } catch (err) {
      const secs = parsePinRateLimitSeconds(err);
      if (secs !== null) {
        cooldownSecondsRef.current = secs;
        setCooldownSeconds(secs);
        setError(null);
      } else {
        needsFocusRestoreRef.current = true;
        setError(humanizePosError(err, 'Authorization failed'));
      }
      setPinSync('');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [reasonLabel, requireReason, setPinSync]);

  const appendDigit = useCallback(
    (digit: string) => {
      if (submittingRef.current || cooldownSecondsRef.current > 0) return;
      if (!/^\d$/.test(digit)) return;
      setError(null);
      setPinSync(pinRef.current.length < 4 ? pinRef.current + digit : pinRef.current);
    },
    [setPinSync],
  );

  const backspacePin = useCallback(() => {
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    setError(null);
    setPinSync(pinRef.current.slice(0, -1));
  }, [setPinSync]);

  const clearPin = useCallback(() => {
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    setError(null);
    setPinSync('');
  }, [setPinSync]);

  const handlersRef = useRef({
    appendDigit,
    backspacePin,
    clearPin,
    handlePasteText,
    executeSubmit,
  });
  handlersRef.current = {
    appendDigit,
    backspacePin,
    clearPin,
    handlePasteText,
    executeSubmit,
  };

  useDialogFocusTrap(dialogRef, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (!submittingRef.current) {
          e.preventDefault();
          onCancelRef.current();
        }
        return;
      }

      const target = e.target as HTMLElement | null;
      // Keep Reason text input and native PIN input isolated from global PIN capture
      if (target?.id === 'owner-modal-reason' || target?.id === 'owner-modal-pin') {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (submittingRef.current || cooldownSecondsRef.current > 0) {
        if (/^\d$/.test(e.key) || e.key === 'Backspace' || e.key === 'Enter') {
          if (e.key === 'Enter' && target instanceof HTMLButtonElement) {
            return;
          }
          e.preventDefault();
        }
        return;
      }

      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        handlersRef.current.appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handlersRef.current.backspacePin();
      } else if (e.key === 'Enter') {
        if (target instanceof HTMLButtonElement) {
          return;
        }
        e.preventDefault();
        void handlersRef.current.executeSubmit();
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'owner-modal-pin' || target?.id === 'owner-modal-reason') {
        return;
      }
      e.preventDefault();
      if (submittingRef.current || cooldownSecondsRef.current > 0) return;
      handlersRef.current.handlePasteText(e.clipboardData?.getData('text') ?? '');
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handlePaste);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const displayError =
    cooldownSeconds > 0
      ? `Too many incorrect Owner PIN attempts. Please wait ${cooldownSeconds} second${cooldownSeconds === 1 ? '' : 's'} before trying again.`
      : error;

  const slotCount = 4;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/35 backdrop-blur-xs p-4"
      onClick={() => {
        if (!submittingRef.current) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-warm-lg focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#F3EADA] border border-[#E3D7C5] text-[#D98A1F] flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight text-[#2B1E16]">
                {title}
              </h2>
              {description && (
                <p className="text-xs text-[#6E5A4B] mt-0.5">{description}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            data-modal-cancel="true"
            disabled={submitting}
            aria-label="Close modal"
            onClick={onCancel}
            className="w-8 h-8 rounded-lg text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] disabled:opacity-40 flex items-center justify-center transition-colors duration-150"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSubmit();
          }}
          className="space-y-3"
        >
          {requireReason && (
            <div>
              <label
                htmlFor="owner-modal-reason"
                className="block text-xs font-semibold text-[#2B1E16] mb-1"
              >
                {reasonLabel}
              </label>
              <input
                ref={reasonInputRef}
                id="owner-modal-reason"
                type="text"
                value={reason}
                disabled={submitting}
                onChange={(e) => {
                  reasonRef.current = e.target.value;
                  setReason(e.target.value);
                  setError(null);
                }}
                placeholder="e.g. Guest changed mind / Wrong entry"
                className="w-full rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2 text-sm text-[#2B1E16] placeholder:text-[#6E5A4B]/70 focus:border-[#D98A1F] focus:bg-[#FFFFFF] focus:outline-none"
                autoFocus
              />
            </div>
          )}

          <div>
            <label
              htmlFor="owner-modal-pin"
              className="block text-xs font-semibold text-[#2B1E16] mb-1.5"
            >
              Owner PIN
            </label>
            <input
              ref={pinInputRef}
              id="owner-modal-pin"
              name="owner-modal-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              maxLength={4}
              value={pin}
              disabled={isLocked}
              aria-invalid={Boolean(displayError)}
              aria-describedby={displayError ? 'owner-modal-error' : undefined}
              onFocus={() => setIsPinFocused(true)}
              onBlur={() => setIsPinFocused(false)}
              onChange={(e) => {
                if (submittingRef.current || cooldownSecondsRef.current > 0) return;
                const raw = e.target.value;
                if (/[^0-9]/.test(raw)) {
                  setPinSync(raw.replace(/[^0-9]/g, '').slice(0, 4));
                  setError('Only an exact 4-digit PIN (0-9) is allowed.');
                  return;
                }
                setPinSync(raw.slice(0, 4));
                setError(null);
              }}
              onPaste={(e) => {
                e.preventDefault();
                if (submittingRef.current || cooldownSecondsRef.current > 0) return;
                handlePasteText(e.clipboardData?.getData('text') ?? '');
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight' ||
                  e.key === 'Home' ||
                  e.key === 'End'
                ) {
                  e.preventDefault();
                  return;
                }
                if (e.key === 'Backspace' && pinRef.current.length === 0) {
                  e.preventDefault();
                  backspacePin();
                }
              }}
              className="sr-only"
              autoFocus={!requireReason}
            />
            <div
              onClick={() => pinInputRef.current?.focus()}
              className={`h-11 rounded-lg border bg-[#FBF6EE] flex items-center justify-center gap-2.5 px-4 cursor-text transition-all duration-150 ${
                isPinFocused && !isLocked
                  ? 'border-[#B83B2A] ring-2 ring-[#B83B2A]/25'
                  : 'border-[#E3D7C5]'
              }`}
            >
              <span role="status" aria-live="polite" className="sr-only">
                {pin.length} of 4 digits entered
              </span>
              {Array.from({ length: slotCount }).map((_, idx) => {
                const filled = idx < pin.length;
                return (
                  <span
                    key={idx}
                    aria-hidden="true"
                    className={`w-3 h-3 rounded-full border transition-all duration-150 ${
                      filled
                        ? 'border-[#2B1E16] bg-[#2B1E16] scale-105'
                        : 'border-[#9E8B76] bg-[#FFFFFF]'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          <div role="group" aria-label="Owner PIN keypad" className="grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={isLocked}
                onClick={() => appendDigit(digit)}
                className="h-11 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-base font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={isLocked}
              onClick={clearPin}
              className="h-11 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[#6E5A4B] transition-all duration-150"
            >
              Clear
            </button>
            <button
              type="button"
              disabled={isLocked}
              onClick={() => appendDigit('0')}
              className="h-11 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-base font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
            >
              0
            </button>
            <button
              type="button"
              disabled={isLocked}
              aria-label="Backspace"
              onClick={backspacePin}
              className="h-11 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[#6E5A4B] flex items-center justify-center transition-all duration-150"
            >
              <Delete className="w-4 h-4" />
            </button>
          </div>

          {displayError && (
            <div
              id="owner-modal-error"
              role="alert"
              aria-live="polite"
              className="rounded-lg bg-[#C62828]/10 border border-[#C62828]/30 px-3 py-2 text-xs font-medium text-[#C62828]"
            >
              {displayError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              data-modal-cancel="true"
              disabled={submitting}
              onClick={onCancel}
              className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-[#2B1E16] transition-all duration-150"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLocked}
              className="px-4 py-2 rounded-lg bg-[#B83B2A] enabled:hover:bg-[#9A2F20] enabled:active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-xs font-bold text-white transition-all duration-150"
            >
              {submitting
                ? 'Checking...'
                : cooldownSeconds > 0
                  ? `Wait ${cooldownSeconds}s`
                  : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
