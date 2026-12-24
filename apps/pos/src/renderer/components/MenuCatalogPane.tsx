import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Image as ImageIcon, Search, X } from 'lucide-react';
import { formatCurrency, SPECIAL_99_OFFER_CATEGORY_NAME, type Category, type Channel } from '@retro/shared';
import type { MenuItemWithDetails } from '../../shared/posApi';
import { getChannelPricePaise } from '../types';

export interface MenuCatalogPaneProps {
  items: MenuItemWithDetails[];
  categories: Category[];
  channel: Channel;
  isLoading?: boolean;
  isActiveTab: boolean;
  externalModalOpen: boolean;
  searchInputRef: React.RefObject<HTMLInputElement>;
  searchClearNonce?: number;
  onAddItem: (item: MenuItemWithDetails) => boolean | void;
  onOpenSettings?: () => void;
}

type MenuViewMode = 'text' | 'photo';

const VIEW_MODE_STORAGE_KEY = 'retro-pos-menu-view-mode';

const CATEGORY_STRIP_COLORS = [
  '#D98A1F', // Mustard
  '#B83B2A', // Retro Brick
  '#2E7D4F', // Sage Green
  '#8C5A3C', // Roasted Coffee
  '#C96A2B', // Burnt Caramel
  '#5E7442', // Olive Leaf
  '#A84A44', // Spiced Berry
  '#6E5A4B', // Warm Cocoa
  '#C4922A', // Golden Honey
  '#3E6B63', // Retro Teal
  '#9B4D2B', // Cinnamon
  '#7E6B3E', // Cardamom
] as const;

function readStoredViewMode(): MenuViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'photo' ? 'photo' : 'text';
  } catch {
    return 'text';
  }
}

function writeStoredViewMode(mode: MenuViewMode): void {
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function isItemSellable(item: MenuItemWithDetails): boolean {
  return item.is_available && (!item.has_variants || item.variants.some((v) => v.is_active));
}

function getItemDisplayPrice(
  item: MenuItemWithDetails,
  channel: Channel,
): { pricePaise: number; hasActiveVariants: boolean } {
  if (item.has_variants) {
    const activeVariants = item.variants.filter((v) => v.is_active);
    if (activeVariants.length > 0) {
      let minPrice = getChannelPricePaise(activeVariants[0], channel);
      for (let i = 1; i < activeVariants.length; i += 1) {
        const nextPrice = getChannelPricePaise(activeVariants[i], channel);
        if (nextPrice < minPrice) minPrice = nextPrice;
      }
      return { pricePaise: minPrice, hasActiveVariants: true };
    }
    return { pricePaise: getChannelPricePaise(item, channel), hasActiveVariants: false };
  }
  return { pricePaise: getChannelPricePaise(item, channel), hasActiveVariants: false };
}

function formatTilePrice(paise: number): string {
  const rounded = Math.round(paise);
  if (rounded % 100 === 0) {
    return `₹${Math.trunc(rounded / 100)}`;
  }
  return formatCurrency(rounded, '₹');
}

function getGridColumnCount(gridEl: HTMLDivElement | null, viewMode: MenuViewMode): number {
  const fallbackCols = viewMode === 'photo' ? 3 : 4;
  if (!gridEl) return fallbackCols;
  const tiles = Array.from(gridEl.querySelectorAll<HTMLButtonElement>('[data-menu-tile]'));
  if (tiles.length === 0) return fallbackCols;
  const firstRect = tiles[0].getBoundingClientRect();
  if (firstRect.width === 0) return fallbackCols;

  let cols = 1;
  for (let i = 1; i < tiles.length; i += 1) {
    if (Math.abs(tiles[i].getBoundingClientRect().top - firstRect.top) < 4) {
      cols += 1;
    } else {
      break;
    }
  }
  return Math.max(1, cols);
}

export function MenuCatalogPane({
  items,
  categories,
  channel,
  isLoading = false,
  isActiveTab,
  externalModalOpen,
  searchInputRef,
  searchClearNonce = 0,
  onAddItem,
  onOpenSettings,
}: MenuCatalogPaneProps) {
  const [viewMode, setViewMode] = useState<MenuViewMode>(readStoredViewMode);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'ALL'>('ALL');
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const [photoUrls, setPhotoUrls] = useState<Record<string, string | null>>({});
  const [brokenPhotos, setBrokenPhotos] = useState<Record<string, true>>({});
  const photoUrlsRef = useRef<Record<string, string | null>>({});
  const photoLoadSeqRef = useRef(0);
  const keyboardSubmitLockRef = useRef(false);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const lastClearNonceRef = useRef(searchClearNonce);
  const scrollUpdateTimerRef = useRef<number | null>(null);

  const categoryStripRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isAggregatorChannel = channel === 'SWIGGY' || channel === 'ZOMATO';

  const offerCategoryIds = useMemo(() => {
    const ids = new Set<number>();
    const target = SPECIAL_99_OFFER_CATEGORY_NAME.toLowerCase();
    for (const cat of categories) {
      if (cat.name.trim().toLowerCase() === target) {
        ids.add(cat.id);
      }
    }
    return ids;
  }, [categories]);

  const activeCategories = useMemo(
    () =>
      categories
        .filter((cat) => cat.is_active !== false && !(isAggregatorChannel && offerCategoryIds.has(cat.id)))
        .slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id),
    [categories, isAggregatorChannel, offerCategoryIds],
  );

  const categoryColorById = useMemo(() => {
    const map = new Map<number, string>();
    activeCategories.forEach((cat, idx) => {
      map.set(cat.id, CATEGORY_STRIP_COLORS[idx % CATEGORY_STRIP_COLORS.length]);
    });
    return map;
  }, [activeCategories]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (isAggregatorChannel && offerCategoryIds.has(item.category_id)) {
        return false;
      }
      if (q) {
        const matchesName = item.name.toLowerCase().includes(q);
        const matchesCode = (item.short_code ?? '').toLowerCase().includes(q);
        return matchesName || matchesCode;
      }
      if (selectedCategoryId !== 'ALL' && item.category_id !== selectedCategoryId) {
        return false;
      }
      return true;
    });
  }, [items, searchQuery, selectedCategoryId, isAggregatorChannel, offerCategoryIds]);

  const updateCategoryScrollButtons = useCallback(() => {
    const el = categoryStripRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute scroll arrows whenever category strip changes
  useEffect(() => {
    updateCategoryScrollButtons();
    const el = categoryStripRef.current;
    if (!el) return;

    const handleResize = () => updateCategoryScrollButtons();
    window.addEventListener('resize', handleResize);

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateCategoryScrollButtons);
      observer.observe(el);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [activeCategories, updateCategoryScrollButtons]);

  useEffect(() => {
    if (viewMode !== 'photo' || !isActiveTab) return;
    const getPhotoDataUrl = window.posApi?.getMenuPhotoDataUrl;
    if (!getPhotoDataUrl) return;

    const activePaths = Array.from(
      new Set(
        items
          .map((item) => item.photo_path)
          .filter((p): p is string => typeof p === 'string' && p.length > 0),
      ),
    );
    const activeSet = new Set(activePaths);

    if (activePaths.length === 0) {
      if (Object.keys(photoUrlsRef.current).length > 0) {
        photoUrlsRef.current = {};
        setPhotoUrls({});
      }
      setBrokenPhotos((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      return;
    }

    let cancelled = false;
    const seq = ++photoLoadSeqRef.current;

    void Promise.all(
      activePaths.map(async (photoPath) => {
        try {
          const url = await getPhotoDataUrl(photoPath);
          return [photoPath, url ?? null] as const;
        } catch {
          return [photoPath, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled || seq !== photoLoadSeqRef.current) return;

      const prevUrls = photoUrlsRef.current;
      const nextUrls: Record<string, string | null> = {};
      for (const [photoPath, url] of entries) {
        nextUrls[photoPath] = url;
      }

      const prevKeys = Object.keys(prevUrls);
      const urlsChanged =
        prevKeys.length !== activePaths.length ||
        activePaths.some((p) => !(p in prevUrls) || prevUrls[p] !== nextUrls[p]);

      setBrokenPhotos((prev) => {
        let changed = false;
        const next: Record<string, true> = {};
        for (const key of Object.keys(prev)) {
          if (activeSet.has(key) && prevUrls[key] === nextUrls[key]) {
            next[key] = true;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      if (urlsChanged) {
        photoUrlsRef.current = nextUrls;
        setPhotoUrls(nextUrls);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [items, viewMode, isActiveTab]);

  // Reset grid keyboard cursor when the visible list changes
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally reset focus cursor on filter change
  useEffect(() => {
    setFocusedIndex(null);
  }, [searchQuery, selectedCategoryId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally reset submit lock when search results change
  useEffect(() => {
    keyboardSubmitLockRef.current = false;
  }, [searchQuery, filteredItems]);

  useEffect(() => {
    if (searchClearNonce === lastClearNonceRef.current) return;
    lastClearNonceRef.current = searchClearNonce;
    if (searchClearNonce <= 0) return;
    if (searchQueryRef.current) {
      setSearchQuery('');
      setFocusedIndex(null);
      searchInputRef.current?.focus();
    }
  }, [searchClearNonce, searchInputRef]);

  useEffect(() => {
    return () => {
      if (scrollUpdateTimerRef.current !== null) {
        window.clearTimeout(scrollUpdateTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectedCategoryId !== 'ALL' && !activeCategories.some((c) => c.id === selectedCategoryId)) {
      setSelectedCategoryId('ALL');
    }
  }, [activeCategories, selectedCategoryId]);

  // Esc clears active search or grid focus when no modal is open
  useEffect(() => {
    if (!isActiveTab || externalModalOpen) return;

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inGrid = Boolean(gridRef.current?.contains(document.activeElement));
      if (searchQuery) {
        e.preventDefault();
        setSearchQuery('');
        setFocusedIndex(null);
        if (inGrid) {
          searchInputRef.current?.focus();
        }
      } else if (focusedIndex !== null || inGrid) {
        e.preventDefault();
        setFocusedIndex(null);
        searchInputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [isActiveTab, externalModalOpen, searchQuery, focusedIndex, searchInputRef]);

  function scheduleScrollButtonsUpdate(delayMs = 180) {
    if (scrollUpdateTimerRef.current !== null) {
      window.clearTimeout(scrollUpdateTimerRef.current);
    }
    scrollUpdateTimerRef.current = window.setTimeout(() => {
      scrollUpdateTimerRef.current = null;
      updateCategoryScrollButtons();
    }, delayMs);
  }

  function handleSelectCategory(
    categoryId: number | 'ALL',
    buttonEl?: HTMLButtonElement | null,
  ) {
    setSelectedCategoryId(categoryId);
    setSearchQuery('');
    setFocusedIndex(null);
    buttonEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    scheduleScrollButtonsUpdate(180);
  }

  function handleViewModeChange(nextMode: MenuViewMode) {
    setViewMode(nextMode);
    writeStoredViewMode(nextMode);
  }

  function scrollCategoriesBy(direction: -1 | 1) {
    const el = categoryStripRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.6)) * direction;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: step, behavior: 'smooth' });
    } else {
      el.scrollLeft += step;
    }
    // Update immediately for JSDOM or zero-duration scrolls
    scheduleScrollButtonsUpdate(120);
  }

  function focusTileAt(index: number) {
    if (index < 0 || index >= filteredItems.length) return;
    setFocusedIndex(index);
    const tileEl = tileRefs.current[index];
    if (tileEl) {
      if (typeof tileEl.scrollIntoView === 'function') {
        tileEl.scrollIntoView({ block: 'nearest' });
      }
      if (!tileEl.disabled) {
        tileEl.focus();
      } else {
        // Keep focus inside grid so subsequent arrow keys navigate past sold-out slots
        gridRef.current?.focus();
      }
    }
  }

  function addItemFromKeyboard(item: MenuItemWithDetails) {
    if (!isItemSellable(item) || keyboardSubmitLockRef.current) return;
    keyboardSubmitLockRef.current = true;
    const added = onAddItem(item);
    if (added === false) {
      keyboardSubmitLockRef.current = false;
      return;
    }
    if (searchQuery) {
      setSearchQuery('');
      setFocusedIndex(null);
      searchInputRef.current?.focus();
    } else {
      queueMicrotask(() => {
        keyboardSubmitLockRef.current = false;
      });
    }
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!isActiveTab || externalModalOpen) return;

    if (e.key === 'ArrowDown' && filteredItems.length > 0) {
      e.preventDefault();
      focusTileAt(0);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.repeat || keyboardSubmitLockRef.current) return;
      if (filteredItems.length === 1) {
        addItemFromKeyboard(filteredItems[0]);
      } else if (focusedIndex !== null && filteredItems[focusedIndex]) {
        addItemFromKeyboard(filteredItems[focusedIndex]);
      }
    }
  }

  function handleGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!isActiveTab || externalModalOpen || filteredItems.length === 0) return;

    const target = e.target as HTMLElement | null;
    const domTileIndex = target?.closest('[data-menu-tile]')
      ? tileRefs.current.findIndex((el) => el === target.closest('[data-menu-tile]'))
      : -1;
    const currentIdx = domTileIndex >= 0 ? domTileIndex : focusedIndex;
    if (currentIdx === null || currentIdx < 0 || currentIdx >= filteredItems.length) return;

    const cols = getGridColumnCount(gridRef.current, viewMode);

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      focusTileAt(Math.min(filteredItems.length - 1, currentIdx + 1));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      focusTileAt(Math.max(0, currentIdx - 1));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const currentRow = Math.floor(currentIdx / cols);
      const lastRow = Math.floor((filteredItems.length - 1) / cols);
      if (currentRow < lastRow) {
        focusTileAt(Math.min(filteredItems.length - 1, currentIdx + cols));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (currentIdx - cols >= 0) {
        focusTileAt(currentIdx - cols);
      } else {
        setFocusedIndex(null);
        searchInputRef.current?.focus();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.repeat || keyboardSubmitLockRef.current) return;
      addItemFromKeyboard(filteredItems[currentIdx]);
    }
  }

  return (
    <section
      aria-label="Menu catalog"
      className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#FBF6EE] p-3.5 gap-2.5"
    >
      {/* Top Control Row (44px) */}
      <div className="h-[44px] shrink-0 flex items-center gap-2.5">
        <div className="relative flex-1 min-w-0 h-full">
          <Search
            aria-hidden="true"
            className="w-4 h-4 text-[#6E5A4B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          />
          <input
            ref={searchInputRef}
            type="text"
            aria-label="Search menu items"
            value={searchQuery}
            onChange={(e) => {
              const nextValue = e.target.value;
              setSearchQuery(nextValue);
              if (nextValue.trim().length > 0 && selectedCategoryId !== 'ALL') {
                setSelectedCategoryId('ALL');
              }
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search item or short code..."
            className="w-full h-full rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] pl-9 pr-8 text-[14px] text-[#2B1E16] placeholder:text-[#6E5A4B]/70 focus:border-[#D98A1F] focus:outline-none focus:ring-2 focus:ring-[#D98A1F]/20 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setSearchQuery('');
                setFocusedIndex(null);
                searchInputRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#F3EADA] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Menu view mode"
          className="h-full shrink-0 inline-flex items-center rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] p-1 gap-1"
        >
          <button
            type="button"
            aria-pressed={viewMode === 'text'}
            onClick={() => handleViewModeChange('text')}
            className={`h-full px-3 rounded-[6px] text-[13px] font-semibold transition-colors ${
              viewMode === 'text'
                ? 'bg-[#D98A1F] text-[#2B1E16]'
                : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
            }`}
          >
            Text
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'photo'}
            onClick={() => handleViewModeChange('photo')}
            className={`h-full px-3 rounded-[6px] text-[13px] font-semibold transition-colors ${
              viewMode === 'photo'
                ? 'bg-[#D98A1F] text-[#2B1E16]'
                : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
            }`}
          >
            Photo
          </button>
        </div>
      </div>

      {/* 1-Row Horizontal Category Scroll Strip (42px) */}
      <div className="h-[42px] shrink-0 flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          aria-label="Scroll categories left"
          disabled={!canScrollLeft}
          onClick={() => scrollCategoriesBy(-1)}
          className="h-[34px] w-[30px] shrink-0 inline-flex items-center justify-center rounded-full border border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div
          ref={categoryStripRef}
          onScroll={updateCategoryScrollButtons}
          onWheel={(e) => {
            const el = categoryStripRef.current;
            if (!el) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
              el.scrollLeft += e.deltaY;
            }
          }}
          role="tablist"
          aria-label="Menu categories"
          className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden py-0.5 pr-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedCategoryId === 'ALL'}
            onClick={(e) => handleSelectCategory('ALL', e.currentTarget)}
            className={`h-[34px] px-3.5 rounded-full text-[13px] font-semibold whitespace-nowrap shrink-0 border transition-colors ${
              selectedCategoryId === 'ALL'
                ? 'bg-[#D98A1F] border-[#D98A1F] text-[#2B1E16] font-bold'
                : 'bg-[#FFFFFF] border-[#E3D7C5] text-[#2B1E16] hover:bg-[#F3EADA]'
            }`}
          >
            All
          </button>

          {activeCategories.map((cat) => {
            const active = selectedCategoryId === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={(e) => handleSelectCategory(cat.id, e.currentTarget)}
                className={`h-[34px] px-3.5 rounded-full text-[13px] font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                  active
                    ? 'bg-[#D98A1F] border-[#D98A1F] text-[#2B1E16] font-bold'
                    : 'bg-[#FFFFFF] border-[#E3D7C5] text-[#2B1E16] hover:bg-[#F3EADA]'
                }`}
              >
                {cat.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-label="Scroll categories right"
          disabled={!canScrollRight}
          onClick={() => scrollCategoriesBy(1)}
          className="h-[34px] w-[30px] shrink-0 inline-flex items-center justify-center rounded-full border border-[#E3D7C5] bg-[#FFFFFF] text-[#2B1E16] hover:bg-[#F3EADA] disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Item Grid */}
      <div
        ref={gridRef}
        tabIndex={-1}
        onKeyDown={handleGridKeyDown}
        onBlur={(e) => {
          if (externalModalOpen) return;
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFocusedIndex(null);
          }
        }}
        className={`flex-1 min-h-0 overflow-y-auto pr-1 outline-none grid gap-2.5 content-start ${
          viewMode === 'photo'
            ? 'grid-cols-2 md:grid-cols-3 2xl:grid-cols-4'
            : 'grid-cols-2 md:grid-cols-3 xl:grid-cols-4'
        }`}
      >
        {filteredItems.map((item, index) => {
          const sellable = isItemSellable(item);
          const { pricePaise, hasActiveVariants } = getItemDisplayPrice(item, channel);
          const categoryColor = categoryColorById.get(item.category_id) ?? '#D98A1F';
          const isKeyboardFocused = focusedIndex === index;

          const resolvedPhotoUrl = item.photo_path ? photoUrls[item.photo_path] : null;
          const showPhoto =
            viewMode === 'photo' &&
            Boolean(item.photo_path && resolvedPhotoUrl && !brokenPhotos[item.photo_path]);

          return (
            <button
              key={item.id}
              ref={(el) => {
                tileRefs.current[index] = el;
              }}
              type="button"
              data-menu-tile
              data-item-id={item.id}
              disabled={!sellable}
              onClick={() => {
                if (!sellable) return;
                setFocusedIndex(null);
                onAddItem(item);
              }}
              className={`group relative overflow-hidden rounded-[8px] border text-left transition-all flex flex-col justify-between ${
                viewMode === 'photo' ? 'min-h-[168px]' : 'min-h-[96px]'
              } ${
                sellable
                  ? 'border-[#E3D7C5] bg-[#FFFFFF] hover:border-[#D98A1F] hover:-translate-y-[1px] hover:shadow-[0_2px_8px_rgba(43,30,22,0.08)] active:translate-y-0 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A1F]'
                  : 'border-[#E3D7C5] bg-[#F3EADA]/50 opacity-45 cursor-not-allowed'
              } ${isKeyboardFocused ? 'ring-2 ring-[#D98A1F] border-[#D98A1F]' : ''}`}
            >
              {/* 3px Left Category Color Strip */}
              <span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 w-[3px] z-10"
                style={{ backgroundColor: categoryColor }}
              />

              {viewMode === 'photo' && (
                <div className="w-full aspect-[16/10] shrink-0 overflow-hidden bg-[#F3EADA] border-b border-[#E3D7C5] flex items-center justify-center">
                  {showPhoto && resolvedPhotoUrl && item.photo_path ? (
                    <img
                      src={resolvedPhotoUrl}
                      alt={item.name}
                      className={`w-full h-full object-cover transition-transform duration-200 ${
                        sellable ? 'group-hover:scale-[1.03]' : ''
                      }`}
                      onError={() => {
                        const failedPath = item.photo_path;
                        if (failedPath) {
                          setBrokenPhotos((prev) =>
                            prev[failedPath] ? prev : { ...prev, [failedPath]: true },
                          );
                        }
                      }}
                    />
                  ) : (
                    <ImageIcon aria-hidden="true" className="w-6 h-6 text-[#6E5A4B]/45" />
                  )}
                </div>
              )}

              <div className="flex-1 w-full pl-3.5 pr-2.5 py-2.5 flex flex-col justify-between gap-2">
                {/* Top row: Veg/Non-Veg indicator dot + Offer badge / Short Code */}
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 shrink-0 min-w-0">
                    <span
                      title={item.is_veg ? 'Veg' : 'Non-Veg'}
                      aria-hidden="true"
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        item.is_veg ? 'bg-[#2E7D4F]' : 'bg-[#C62828]'
                      }`}
                    />
                    <span className="sr-only">
                      {item.is_veg ? 'Vegetarian' : 'Non-Vegetarian'}
                    </span>
                    {offerCategoryIds.has(item.category_id) && (
                      <span className="inline-flex items-center rounded bg-[#B83B2A] px-1.5 py-0.5 text-[9px] font-bold tracking-wider uppercase text-[#FFFFFF] leading-none whitespace-nowrap">
                        ₹99 OFFER
                      </span>
                    )}
                  </span>
                  {item.short_code ? (
                    <span className="text-[11px] font-medium tabular-nums text-[#6E5A4B] tracking-tight truncate">
                      {item.short_code}
                    </span>
                  ) : (
                    <span />
                  )}
                </div>

                {/* Middle: Item Name (2-line clamp) */}
                <span className="text-[13px] font-semibold leading-snug text-[#2B1E16] line-clamp-2">
                  {item.name}
                </span>

                {/* Bottom: Bold Tabular Price */}
                <div className="flex items-baseline justify-between gap-1.5">
                  <span className="text-[14px] font-bold tabular-nums text-[#2B1E16]">
                    {hasActiveVariants && (
                      <span className="text-[11px] font-medium text-[#6E5A4B] mr-1">From </span>
                    )}
                    {formatTilePrice(pricePaise)}
                  </span>
                </div>
              </div>

              {/* Crisp SOLD OUT / Unavailable Overlay */}
              {!sellable && (
                <span className="pointer-events-none absolute top-2 right-2 z-20 rounded bg-[#2B1E16] px-1.5 py-0.5 text-[10px] font-bold tracking-wider uppercase text-[#FBF6EE]">
                  {!item.is_available ? 'SOLD OUT' : 'UNAVAILABLE'}
                </span>
              )}
            </button>
          );
        })}

        {isLoading && items.length === 0 && (
          <div
            role="status"
            aria-live="polite"
            className="col-span-full py-10 flex flex-col items-center justify-center gap-3 text-center"
          >
            <div className="w-full grid grid-cols-2 md:grid-cols-4 gap-2.5 opacity-60">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-[96px] rounded-[8px] border border-[#E3D7C5] bg-[#F3EADA]/65 animate-pulse"
                />
              ))}
            </div>
            <p className="text-[13px] font-medium text-[#6E5A4B]">Loading menu...</p>
          </div>
        )}

        {!isLoading && items.length === 0 && (
          <div className="col-span-full py-12 px-4 flex flex-col items-center justify-center gap-2.5 text-center">
            <p className="text-[14px] font-semibold text-[#2B1E16]">
              Your menu catalog is empty.
            </p>
            <p className="text-[12px] text-[#6E5A4B] max-w-sm">
              Add categories and items or import a menu JSON/CSV in Settings &amp; Menu.
            </p>
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="mt-1 px-3.5 py-2 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] text-[13px] font-semibold text-[#2B1E16] hover:bg-[#F3EADA] transition-colors"
              >
                Open Settings &amp; Menu
              </button>
            )}
          </div>
        )}

        {!isLoading && items.length > 0 && filteredItems.length === 0 && (
          <div className="col-span-full py-12 flex flex-col items-center justify-center gap-2 text-center">
            <p className="text-[14px] text-[#6E5A4B]">
              {searchQuery.trim()
                ? `No menu items match "${searchQuery.trim()}".`
                : 'No menu items in this category.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedCategoryId('ALL');
                setFocusedIndex(null);
                searchInputRef.current?.focus();
              }}
              className="px-3 py-1.5 rounded-[8px] border border-[#E3D7C5] bg-[#FFFFFF] text-[13px] font-semibold text-[#2B1E16] hover:bg-[#F3EADA] transition-colors"
            >
              View all items
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
