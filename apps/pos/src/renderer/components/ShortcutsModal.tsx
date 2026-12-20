import { useEffect, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useDialogFocusTrap } from '../utils/posUi';

interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'F2', action: 'Focus Search' },
  { keys: 'F4', action: 'Hold / Send KOT' },
  { keys: 'F8', action: 'Confirm Order / Pay' },
  { keys: 'Esc', action: 'Close Modal' },
  { keys: 'Arrow Keys', action: 'Navigate Grid' },
  { keys: 'Alt+1..4', action: 'Switch Channel' },
];

export function ShortcutsModal({ isOpen, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useDialogFocusTrap(dialogRef, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    closeBtnRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/35 backdrop-blur-xs p-4"
      onClick={() => onClose()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-warm-lg focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#F3EADA] border border-[#E3D7C5] text-[#B83B2A] flex items-center justify-center">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight text-[#2B1E16]">
                Keyboard Shortcuts
              </h2>
              <p className="text-xs text-[#6E5A4B]">
                Counter billing controls for fast service
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] flex items-center justify-center transition-colors duration-150"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {SHORTCUTS.map(({ keys, action }) => (
            <div
              key={keys}
              className="flex items-center justify-between gap-3 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-3 py-2.5"
            >
              <span className="text-xs font-medium text-[#2B1E16]">{action}</span>
              <kbd className="shrink-0 rounded-md border border-[#E3D7C5] bg-[#FFFFFF] px-2 py-1 text-[11px] font-semibold text-[#6E5A4B] tabular-nums shadow-xs">
                {keys}
              </kbd>
            </div>
          ))}
        </div>

        <p className="mt-4 text-[11px] text-[#6E5A4B]">
          Tip: While searching the menu, press Enter when a single item matches to add it directly.
        </p>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/70 active:scale-[0.98] text-xs font-semibold text-[#2B1E16] transition-all duration-150"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
