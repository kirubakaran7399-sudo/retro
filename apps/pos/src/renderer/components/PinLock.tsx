import { useCallback, useEffect, useRef, useState } from 'react';
import { Delete } from 'lucide-react';
import retroLogoUrl from '../assets/retro-logo.png';
import type { StaffSession } from '@retro/shared';
import { humanizePosError } from '../utils/posUi';

interface PinLockProps {
  restaurantName: string;
  onUnlock: (session: StaffSession, enteredPin: string) => void;
}

export function PinLock({ restaurantName, onUnlock }: PinLockProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const pinRef = useRef('');
  const submittingRef = useRef(false);
  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const onUnlockRef = useRef(onUnlock);
  onUnlockRef.current = onUnlock;

  const setPinSync = useCallback((next: string) => {
    pinRef.current = next;
    setPin(next);
  }, []);

  const appendDigit = useCallback((digit: string) => {
    if (submittingRef.current) return;
    setError(null);
    setPinSync(pinRef.current.length < 8 ? pinRef.current + digit : pinRef.current);
  }, [setPinSync]);

  const backspacePin = useCallback(() => {
    if (submittingRef.current) return;
    setError(null);
    setPinSync(pinRef.current.slice(0, -1));
  }, [setPinSync]);

  const clearPin = useCallback(() => {
    if (submittingRef.current) return;
    setError(null);
    setPinSync('');
  }, [setPinSync]);

  const submitPin = useCallback(async () => {
    const candidate = pinRef.current;
    if (submittingRef.current) return;
    if (candidate.length < 4) {
      setError('Enter at least 4 digits.');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const session = await window.posApi.verifyPin(candidate);
      if (!session) {
        setError('Invalid PIN. Please try again.');
        setPinSync('');
      } else {
        onUnlockRef.current(session, candidate);
      }
    } catch (err) {
      setError(humanizePosError(err, 'Authentication failed'));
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
    submitPin,
  });
  handlersRef.current = {
    appendDigit,
    backspacePin,
    clearPin,
    submitPin,
  };

  useEffect(() => {
    pinInputRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'staff-pin-input') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (submittingRef.current) {
        if (
          (e.key >= '0' && e.key <= '9') ||
          e.key === 'Backspace' ||
          e.key === 'Escape' ||
          e.key === 'Enter'
        ) {
          e.preventDefault();
        }
        return;
      }

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handlersRef.current.appendDigit(e.key);
      } else if (e.key === 'Backspace') {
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
      if (target?.id === 'staff-pin-input' || submittingRef.current) return;
      const digits = (e.clipboardData?.getData('text') ?? '').replace(/\D/g, '').slice(0, 8);
      if (!digits) return;
      e.preventDefault();
      setError(null);
      setPinSync(digits);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handlePaste);
    };
  }, [setPinSync]);

  const slotCount = Math.min(8, Math.max(4, pin.length));

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FBF6EE] p-6 relative overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_top,#F3EADA_0%,rgba(251,246,238,0.85)_55%,#FBF6EE_100%)] backdrop-blur-xs"
      />
      <div className="relative w-full max-w-sm rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-6 shadow-warm-lg text-[#2B1E16]">
        <div className="flex flex-col items-center text-center mb-5">
          <img
            src={retroLogoUrl}
            alt={restaurantName}
            className="w-16 h-16 object-contain mb-2.5 select-none drop-shadow-xs"
          />
          <h1 className="text-xl font-bold tracking-tight text-[#2B1E16]">
            {restaurantName}
          </h1>
          <p className="text-xs font-medium text-[#6E5A4B] mt-1">
            Enter Staff PIN
          </p>
        </div>

        <label htmlFor="staff-pin-input" className="sr-only">
          Staff PIN
        </label>
        <input
          ref={pinInputRef}
          id="staff-pin-input"
          type="password"
          inputMode="numeric"
          value={pin}
          disabled={submitting}
          onChange={(e) => {
            if (submittingRef.current) return;
            const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
            setPinSync(digits);
            setError(null);
          }}
          onPaste={(e) => {
            if (submittingRef.current) return;
            const digits = (e.clipboardData?.getData('text') ?? '').replace(/\D/g, '').slice(0, 8);
            if (!digits) return;
            e.preventDefault();
            setPinSync(digits);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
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
          aria-label="PIN display"
          onClick={() => pinInputRef.current?.focus()}
          className="mb-4 h-12 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] flex items-center justify-center gap-2.5 px-4 cursor-text"
        >
          {Array.from({ length: slotCount }).map((_, idx) => {
            const filled = idx < pin.length;
            return (
              <span
                key={idx}
                className={`w-3.5 h-3.5 rounded-full border transition-all duration-150 ${
                  filled
                    ? 'border-[#2B1E16] bg-[#2B1E16] scale-105'
                    : 'border-[#E3D7C5] bg-[#FFFFFF]'
                }`}
              />
            );
          })}
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-lg bg-[#C62828]/10 border border-[#C62828]/30 px-3 py-2 text-xs font-medium text-[#C62828] text-center"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              disabled={submitting}
              onClick={() => appendDigit(digit)}
              className="h-12 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:scale-[0.98] disabled:opacity-50 text-lg font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            disabled={submitting}
            onClick={clearPin}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] active:scale-[0.98] disabled:opacity-50 text-xs font-semibold text-[#6E5A4B] transition-all duration-150"
          >
            Clear
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => appendDigit('0')}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:scale-[0.98] disabled:opacity-50 text-lg font-semibold text-[#2B1E16] tabular-nums transition-all duration-150"
          >
            0
          </button>
          <button
            type="button"
            disabled={submitting}
            aria-label="Backspace"
            onClick={backspacePin}
            className="h-12 rounded-lg border border-[#E3D7C5] bg-[#F3EADA]/80 hover:bg-[#F3EADA] active:scale-[0.98] disabled:opacity-50 text-xs font-semibold text-[#6E5A4B] flex items-center justify-center transition-all duration-150"
          >
            <Delete className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={() => void submitPin()}
          className="mt-4 w-full h-11 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] active:scale-[0.99] disabled:opacity-40 text-white font-bold text-sm transition-all duration-150"
        >
          {submitting ? 'Verifying...' : 'Unlock POS'}
        </button>

        <p className="mt-4 text-[11px] text-center text-[#6E5A4B]">
          Enter 4–8 digit PIN. Contact Owner if you need a PIN reset.
        </p>
        <p className="mt-1.5 text-[10px] font-semibold text-center text-[#6E5A4B]/75 tabular-nums">
          v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.2'}
        </p>
      </div>
    </div>
  );
}
