import { useCallback, useEffect, useRef, useState } from 'react';
import { Delete } from 'lucide-react';
import retroLogoUrl from '../assets/retro-logo.png';
import type { StaffSession } from '@retro/shared';
import {
  humanizePosError,
  parsePinRateLimitSeconds,
  parseStrict4DigitPinPaste,
} from '../utils/posUi';

interface PinLockProps {
  restaurantName: string;
  pendingPrintAlertCount?: number;
  onUnlock: (session: StaffSession, enteredPin: string) => void;
}

export function PinLock({ restaurantName, pendingPrintAlertCount = 0, onUnlock }: PinLockProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [ownerOnlyLock, setOwnerOnlyLock] = useState(false);
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [logoError, setLogoError] = useState(false);

  const pinRef = useRef('');
  const submittingRef = useRef(false);
  const cooldownSecondsRef = useRef(0);
  const needsFocusRestoreRef = useRef(false);
  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const onUnlockRef = useRef(onUnlock);
  onUnlockRef.current = onUnlock;

  const isLocked = submitting || cooldownSeconds > 0;
  const cooldownActive = cooldownSeconds > 0;

  useEffect(() => {
    if (!cooldownActive) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        const next = prev <= 1 ? 0 : prev - 1;
        cooldownSecondsRef.current = next;
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownActive]);

  useEffect(() => {
    if (submitting || cooldownSeconds > 0 || !needsFocusRestoreRef.current) return;
    needsFocusRestoreRef.current = false;
    const rafId = requestAnimationFrame(() => {
      pinInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(rafId);
  }, [submitting, cooldownSeconds]);

  const setPinSync = useCallback((next: string) => {
    pinRef.current = next;
    setPin(next);
  }, []);

  const appendDigit = useCallback((digit: string) => {
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    if (!/^\d$/.test(digit)) return;
    setError(null);
    setPinSync(pinRef.current.length < 4 ? pinRef.current + digit : pinRef.current);
  }, [setPinSync]);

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

  const handlePasteText = useCallback((rawText: string) => {
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    const res = parseStrict4DigitPinPaste(rawText);
    if (res.ok) {
      setError(null);
      setPinSync(res.value);
    } else {
      setError(res.error);
    }
  }, [setPinSync]);

  const submitPin = useCallback(async () => {
    const candidate = pinRef.current;
    if (submittingRef.current || cooldownSecondsRef.current > 0) return;
    if (candidate.length !== 4) {
      setError('Enter 4 digits.');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const session = await window.posApi.verifyPin(candidate);
      if (!session) {
        needsFocusRestoreRef.current = true;
        setError('Incorrect staff PIN. Please check the digits and try again.');
        setPinSync('');
      } else {
        setOwnerOnlyLock(false);
        onUnlockRef.current(session, candidate);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      const secs = parsePinRateLimitSeconds(err);
      if (secs !== null) {
        cooldownSecondsRef.current = secs;
        setCooldownSeconds(secs);
        setError(null);
      } else if (
        errMsg.includes('OWNER_PIN_REQUIRED') &&
        !errMsg.includes('OWNER_PIN_REQUIRED_FOR_DISCOUNT')
      ) {
        needsFocusRestoreRef.current = true;
        setOwnerOnlyLock(true);
        setError(null);
      } else {
        needsFocusRestoreRef.current = true;
        setError(humanizePosError(err, 'Authentication failed'));
      }
      setPinSync('');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [setPinSync]);

  const handlersRef = useRef({
    appendDigit,
    backspacePin,
    clearPin,
    handlePasteText,
    submitPin,
  });
  handlersRef.current = {
    appendDigit,
    backspacePin,
    clearPin,
    handlePasteText,
    submitPin,
  };

  useEffect(() => {
    pinInputRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      if (target?.id === 'staff-pin-input') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (submittingRef.current || cooldownSecondsRef.current > 0) {
        if (
          /^\d$/.test(e.key) ||
          e.key === 'Backspace' ||
          e.key === 'Delete' ||
          e.key === 'Escape' ||
          e.key === 'Enter'
        ) {
          e.preventDefault();
        }
        return;
      }

      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        handlersRef.current.appendDigit(e.key);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        handlersRef.current.backspacePin();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handlersRef.current.clearPin();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void handlersRef.current.submitPin();
      }
    };

    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'staff-pin-input') return;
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
  }, []);

  const displayError =
    cooldownSeconds > 0
      ? `Too many incorrect Owner PIN attempts. Please wait ${cooldownSeconds} second${cooldownSeconds === 1 ? '' : 's'} before trying again.`
      : error;

  const describedByIds = [
    'pin-lock-hint',
    ownerOnlyLock ? 'pin-lock-owner-banner' : null,
    displayError ? 'pin-lock-error' : null,
  ]
    .filter(Boolean)
    .join(' ');

  const slotCount = 4;

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FBF6EE] p-6 relative overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_top,#F3EADA_0%,rgba(251,246,238,0.85)_55%,#FBF6EE_100%)] backdrop-blur-xs"
      />
      <div className="relative w-full max-w-sm rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-6 shadow-warm-lg text-[#2B1E16]">
        <div className="flex flex-col items-center text-center mb-5">
          {logoError ? (
            <div
              aria-hidden="true"
              className="w-16 h-16 rounded-full bg-[#B83B2A] text-white flex items-center justify-center text-xl font-bold tracking-wider mb-2.5 select-none shadow-xs"
            >
              RC
            </div>
          ) : (
            <img
              src={retroLogoUrl}
              alt=""
              onError={() => setLogoError(true)}
              className="w-16 h-16 object-contain mb-2.5 select-none drop-shadow-xs"
            />
          )}
          <h1 className="text-xl font-bold tracking-tight text-[#2B1E16] break-words w-full">
            {restaurantName}
          </h1>
          <p className="text-xs font-medium text-[#6E5A4B] mt-1">
            Enter Staff PIN
          </p>
          {pendingPrintAlertCount > 0 && (
            <p
              role="status"
              className="mt-2 rounded-full border border-[#C62828]/35 bg-[#C62828]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#C62828]"
            >
              {pendingPrintAlertCount} pending print {pendingPrintAlertCount === 1 ? 'alert' : 'alerts'} — unlock to retry
            </p>
          )}
        </div>

        <label htmlFor="staff-pin-input" className="sr-only">
          Staff PIN
        </label>
        <input
          ref={pinInputRef}
          id="staff-pin-input"
          name="staff-pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={4}
          value={pin}
          disabled={isLocked}
          aria-invalid={Boolean(displayError)}
          aria-describedby={describedByIds}
          onFocus={() => setIsInputFocused(true)}
          onBlur={() => setIsInputFocused(false)}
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
            } else if (e.key === 'Enter') {
              e.preventDefault();
              void submitPin();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              clearPin();
            }
          }}
          className="sr-only"
          autoFocus
        />

        <div
          onClick={() => pinInputRef.current?.focus()}
          className={`mb-4 h-12 rounded-lg border bg-[#FBF6EE] flex items-center justify-center gap-2.5 px-4 cursor-text transition-all duration-150 ${
            isInputFocused && !isLocked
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
                className={`w-3.5 h-3.5 rounded-full border transition-all duration-150 ${
                  filled
                    ? 'border-[#2B1E16] bg-[#2B1E16] scale-105'
                    : 'border-[#9E8B76] bg-[#FFFFFF]'
                }`}
              />
            );
          })}
        </div>

        {ownerOnlyLock && (
          <div
            id="pin-lock-owner-banner"
            role="alert"
            aria-live="polite"
            className="mb-4 rounded-lg bg-[#FEF3C7] border border-[#D97706]/40 px-3 py-2 text-xs font-medium text-[#92400E] text-center"
          >
            Too many wrong PIN attempts. Enter the Owner PIN to unlock and reset.
          </div>
        )}

        {displayError && (
          <div
            id="pin-lock-error"
            role="alert"
            aria-live="polite"
            className="mb-4 rounded-lg bg-[#C62828]/10 border border-[#C62828]/30 px-3 py-2 text-xs font-medium text-[#C62828] text-center"
          >
            {displayError}
          </div>
        )}

        <div role="group" aria-label="PIN keypad" className="grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={isLocked}
              onClick={() => appendDigit(digit)}
              className="h-12 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-lg font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled={isLocked}
            onClick={clearPin}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[#6E5A4B] transition-all duration-150"
          >
            Clear
          </button>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => appendDigit('0')}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-lg font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
          >
            0
          </button>
          <button
            type="button"
            disabled={isLocked}
            aria-label="Backspace"
            onClick={backspacePin}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 enabled:hover:bg-[#F3EADA] enabled:active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[#6E5A4B] flex items-center justify-center transition-all duration-150"
          >
            <Delete className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          disabled={isLocked}
          onClick={() => void submitPin()}
          className="mt-4 w-full h-11 rounded-lg bg-[#B83B2A] enabled:hover:bg-[#9A2F20] enabled:active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-sm transition-all duration-150"
        >
          {submitting
            ? 'Verifying...'
            : cooldownSeconds > 0
              ? `Wait ${cooldownSeconds}s`
              : 'Unlock POS'}
        </button>

        <p id="pin-lock-hint" className="mt-4 text-[11px] text-center text-[#6E5A4B]">
          Enter 4-digit PIN (0-9). Contact Owner if you need a PIN reset.
        </p>
        <p className="mt-1.5 text-[10px] font-semibold text-center text-[#6E5A4B] tabular-nums">
          v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.9'}
        </p>
      </div>
    </div>
  );
}
