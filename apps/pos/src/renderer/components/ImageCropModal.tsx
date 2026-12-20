import { useEffect, useRef, useState } from 'react';
import { Crop, RotateCcw, X } from 'lucide-react';
import { humanizePosError, useDialogFocusTrap } from '../utils/posUi';

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DragHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };
const MIN_NORM_SIZE = 0.08;
const MAX_OUTPUT_EDGE_PX = 1200;

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

export function applyCropDrag(
  start: CropRect,
  handle: DragHandle,
  dx: number,
  dy: number,
  minSize = MIN_NORM_SIZE,
): CropRect {
  if (handle === 'move') {
    const nextX = Math.max(0, Math.min(1 - start.width, start.x + dx));
    const nextY = Math.max(0, Math.min(1 - start.height, start.y + dy));
    return { ...start, x: nextX, y: nextY };
  }

  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;

  if (handle.includes('w')) {
    left = Math.min(right - minSize, clamp01(start.x + dx));
  }
  if (handle.includes('e')) {
    right = Math.max(left + minSize, clamp01(start.x + start.width + dx));
  }
  if (handle.includes('n')) {
    top = Math.min(bottom - minSize, clamp01(start.y + dy));
  }
  if (handle.includes('s')) {
    bottom = Math.max(top + minSize, clamp01(start.y + start.height + dy));
  }

  return {
    x: left,
    y: top,
    width: Math.max(minSize, right - left),
    height: Math.max(minSize, bottom - top),
  };
}

export function computeOutputDimensions(
  srcW: number,
  srcH: number,
  maxEdge = MAX_OUTPUT_EDGE_PX,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcW));
  const safeH = Math.max(1, Math.round(srcH));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) {
    return { width: safeW, height: safeH };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

interface ImageCropModalProps {
  isOpen: boolean;
  itemName: string;
  imageSrc: string | null;
  outputMime?: 'image/png' | 'image/jpeg';
  busy?: boolean;
  onSaveCropped: (dataUrl: string) => Promise<void>;
  onUseFullImage?: () => Promise<void>;
  onCancel: () => void;
}

const HANDLES: Array<{ id: DragHandle; posClass: string; label: string }> = [
  { id: 'nw', posClass: '-top-1.5 -left-1.5 cursor-nwse-resize', label: 'Resize top-left' },
  { id: 'n', posClass: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize', label: 'Resize top' },
  { id: 'ne', posClass: '-top-1.5 -right-1.5 cursor-nesw-resize', label: 'Resize top-right' },
  { id: 'e', posClass: 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize', label: 'Resize right' },
  { id: 'se', posClass: '-bottom-1.5 -right-1.5 cursor-nwse-resize', label: 'Resize bottom-right' },
  { id: 's', posClass: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize', label: 'Resize bottom' },
  { id: 'sw', posClass: '-bottom-1.5 -left-1.5 cursor-nesw-resize', label: 'Resize bottom-left' },
  { id: 'w', posClass: 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize', label: 'Resize left' },
];

export function ImageCropModal({
  isOpen,
  itemName,
  imageSrc,
  outputMime = 'image/png',
  busy = false,
  onSaveCropped,
  onUseFullImage,
  onCancel,
}: ImageCropModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocusTrap(dialogRef, isOpen);
  const [crop, setCrop] = useState<CropRect>(FULL_CROP);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const dragStateRef = useRef<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startCrop: CropRect;
  } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset crop state when imageSrc changes while modal is open
  useEffect(() => {
    if (!isOpen) return;
    setCrop(FULL_CROP);
    setLoadFailed(false);
    setError(null);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ width: el.naturalWidth, height: el.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [isOpen, imageSrc]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, busy, onCancel]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      const stage = stageRef.current;
      if (!drag || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = (e.clientX - drag.startClientX) / rect.width;
      const dy = (e.clientY - drag.startClientY) / rect.height;
      setCrop(applyCropDrag(drag.startCrop, drag.handle, dx, dy));
    };

    const handlePointerUp = () => {
      dragStateRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const srcWidth = naturalSize ? Math.max(1, Math.round(crop.width * naturalSize.width)) : 0;
  const srcHeight = naturalSize ? Math.max(1, Math.round(crop.height * naturalSize.height)) : 0;
  const outSize = naturalSize ? computeOutputDimensions(srcWidth, srcHeight) : null;

  function beginDrag(handle: DragHandle, e: React.PointerEvent) {
    if (busy) return;
    e.preventDefault();
    e.stopPropagation();
    dragStateRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: crop,
    };
  }

  async function handleConfirmCrop() {
    const img = imgRef.current;
    if (!img || !naturalSize || busy || inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    try {
      const sx = Math.max(0, Math.round(crop.x * naturalSize.width));
      const sy = Math.max(0, Math.round(crop.y * naturalSize.height));
      const sw = Math.max(1, Math.min(naturalSize.width - sx, Math.round(crop.width * naturalSize.width)));
      const sh = Math.max(1, Math.min(naturalSize.height - sy, Math.round(crop.height * naturalSize.height)));
      const target = computeOutputDimensions(sw, sh);

      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Image canvas is unavailable.');
      }
      if (outputMime === 'image/jpeg') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, target.width, target.height);
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, target.width, target.height);
      const dataUrl = canvas.toDataURL(outputMime, 0.92);
      await onSaveCropped(dataUrl);
    } catch (err) {
      setError(humanizePosError(err, 'Failed to crop and save image'));
    } finally {
      inFlightRef.current = false;
    }
  }

  async function handleSkipCrop() {
    if (!onUseFullImage || busy || inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    try {
      await onUseFullImage();
    } catch (err) {
      setError(humanizePosError(err, 'Failed to upload full image'));
    } finally {
      inFlightRef.current = false;
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[#2B1E16]/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Crop Product Photo"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[92vh] flex flex-col rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 text-[#2B1E16] shadow-warm-lg focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#F3EADA] border border-[#E3D7C5] text-[#D98A1F] flex items-center justify-center shrink-0">
              <Crop className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight text-[#2B1E16]">
                Crop Product Photo
              </h2>
              <p className="text-xs text-[#6E5A4B]">
                {itemName} — Drag the box or any corner/edge freely before saving.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="Close crop modal"
            onClick={onCancel}
            className="w-8 h-8 rounded-lg text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] disabled:opacity-40 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex items-center justify-center rounded-xl border border-[#E3D7C5] bg-[#2B1E16]/90 p-3 overflow-hidden">
          {imageSrc && !loadFailed ? (
            <div ref={stageRef} className="relative inline-block max-w-full max-h-[54vh] select-none overflow-hidden">
              <img
                ref={imgRef}
                src={imageSrc}
                alt={`Crop preview for ${itemName}`}
                draggable={false}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                    setNaturalSize({ width: el.naturalWidth, height: el.naturalHeight });
                    setLoadFailed(false);
                  }
                }}
                onError={() => setLoadFailed(true)}
                className="block max-h-[54vh] max-w-full object-contain pointer-events-none"
              />

              {naturalSize && (
                <div
                  data-testid="crop-selection-box"
                  onPointerDown={(e) => beginDrag('move', e)}
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.width * 100}%`,
                    height: `${crop.height * 100}%`,
                    boxShadow: '0 0 0 9999px rgba(43, 30, 22, 0.58)',
                  }}
                  className="absolute border-2 border-[#FFFFFF] cursor-move touch-none"
                >
                  {/* Subtle rule-of-thirds guides */}
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                    {Array.from({ length: 9 }).map((_, idx) => (
                      <div key={idx} className="border border-[#FFFFFF]/25" />
                    ))}
                  </div>

                  {HANDLES.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      aria-label={h.label}
                      onPointerDown={(e) => beginDrag(h.id, e)}
                      className={`absolute w-3.5 h-3.5 rounded-xs border border-[#2B1E16] bg-[#FFFFFF] shadow-sm touch-none ${h.posClass}`}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="py-10 px-4 text-center text-xs text-[#FBF6EE] max-w-sm space-y-1.5">
              <p className="font-semibold">Image preview could not be loaded for cropping.</p>
              {onUseFullImage && (
                <p className="text-[#E3D7C5]">
                  You can still click &ldquo;Use Full Image&rdquo; to upload the selected file as-is.
                </p>
              )}
            </div>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
          >
            {error}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-[#6E5A4B]">
            <button
              type="button"
              disabled={busy || !naturalSize}
              onClick={() => setCrop(FULL_CROP)}
              className="px-2.5 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] disabled:opacity-45 font-semibold text-[#2B1E16] inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
            {naturalSize && outSize && (
              <span className="tabular-nums">
                Selection: <strong className="text-[#2B1E16]">{srcWidth} &times; {srcHeight} px</strong>
                {(outSize.width !== srcWidth || outSize.height !== srcHeight) && (
                  <> &rarr; Saved at {outSize.width} &times; {outSize.height} px</>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="px-3.5 py-2 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
            >
              Cancel
            </button>
            {onUseFullImage && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSkipCrop()}
                className="px-3.5 py-2 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5]/70 disabled:opacity-45 text-xs font-semibold text-[#2B1E16]"
              >
                Use Full Image
              </button>
            )}
            <button
              type="button"
              disabled={busy || !naturalSize || loadFailed}
              onClick={() => void handleConfirmCrop()}
              className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-45 text-xs font-bold text-[#FFFFFF]"
            >
              {busy ? 'Saving...' : 'Save Cropped'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
