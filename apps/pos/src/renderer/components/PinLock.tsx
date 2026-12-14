import { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import type { StaffSession } from '@retro/shared';

interface PinLockProps {
  restaurantName: string;
  onUnlock: (session: StaffSession, enteredPin: string) => void;
}

export function PinLock({ restaurantName, onUnlock }: PinLockProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  async function submitPin(candidate: string) {
    if (!candidate || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const session = await window.posApi.verifyPin(candidate);
      if (!session) {
        setError('Invalid PIN. Please try again.');
        setPin('');
      } else {
        onUnlock(session, candidate);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        setError(null);
        setPin((prev) => (prev.length < 8 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setPin('');
        setError(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void submitPin(pin);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mb-3 text-amber-400">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold tracking-wide text-white">{restaurantName}</h1>
          <p className="text-sm text-slate-400 mt-1">Enter Staff PIN</p>
        </div>

        <div
          aria-label="PIN display"
          className="mb-4 h-12 rounded-xl border border-slate-700 bg-slate-950 flex items-center justify-center gap-3 px-4"
        >
          {pin.length === 0 ? (
            <span className="text-xs text-slate-500">Type 4-8 digits & press Enter</span>
          ) : (
            Array.from({ length: pin.length }).map((_, idx) => (
              <span key={idx} className="w-3 h-3 rounded-full bg-amber-400" />
            ))
          )}
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300 text-center">
            {error}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2.5">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
            <button
              key={digit}
              type="button"
              onClick={() => {
                setError(null);
                setPin((prev) => (prev.length < 8 ? prev + digit : prev));
              }}
              className="h-12 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-lg font-semibold text-white transition"
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setPin('');
              setError(null);
            }}
            className="h-12 rounded-xl bg-slate-800/70 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setPin((prev) => (prev.length < 8 ? `${prev}0` : prev));
            }}
            className="h-12 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-lg font-semibold text-white transition"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => setPin((prev) => prev.slice(0, -1))}
            className="h-12 rounded-xl bg-slate-800/70 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition"
          >
            Backspace
          </button>
        </div>

        <button
          type="button"
          disabled={!pin || submitting}
          onClick={() => void submitPin(pin)}
          className="mt-4 w-full h-11 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-sm transition"
        >
          {submitting ? 'Verifying...' : 'Unlock POS'}
        </button>

        <p className="mt-4 text-[11px] text-center text-slate-500">
          Default Seed PINs — Owner: 1234 • Cashier: 0000
        </p>
      </div>
    </div>
  );
}
