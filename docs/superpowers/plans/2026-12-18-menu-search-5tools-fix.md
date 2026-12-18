# Menu & Search (Left Side — 5 Tools) Fix Plan (Rev 2)

**Goal:** Fix every functional, keyboard, photo-loading, and layout defect uncovered across the 250-iteration (5 × 50) Playwright test sweep on Section 1 (Menu & Search Left Side).

**Scope:** Renderer fix (`apps/pos/src/renderer/components/MenuCatalogPane.tsx`, `apps/pos/src/renderer/components/PosBilling.tsx`, `apps/pos/src/renderer/components/SettingsAndMenuView.tsx`, `apps/pos/src/renderer/App.tsx`) + Vitest unit tests (`apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx`, `batch3Ui.test.tsx`) + re-running all 5 × 50 Playwright Electron checks. Zero backend or SQLite schema changes required.

---

## Implementation Tasks

### Task 1: Fix Photo Loading Race, Cache Refresh, & Uniform Photo Cards (`apps/pos/src/renderer/components/MenuCatalogPane.tsx`)
1. **Batch photo loading without self-cancelling (`MenuCatalogPane.tsx:123-125, 194-235`):**
   - Remove `photoUrls` from the `useEffect` dependency array; depend on `[items, viewMode, isActiveTab]`, and replace `loadingPhotoPathsRef` with `photoLoadSeqRef = useRef(0)` + `let cancelled = false;`.
   - When `viewMode === 'photo'` and `isActiveTab`:
     - Collect unique active `photo_path` strings from `items`.
     - If `activePaths.length === 0`, prune `photoUrls` and `brokenPhotos` to `{}` and return.
     - Otherwise, increment `const seq = ++photoLoadSeqRef.current` and resolve all `activePaths` via `Promise.all(activePaths.map(async (p) => [p, await getPhotoDataUrl(p).catch(() => null)] as const))`.
     - Inside the resolution handler (`if (cancelled || seq !== photoLoadSeqRef.current) return;`):
       - **Prune and update `brokenPhotos` in the same commit batch as `setPhotoUrls`** (never before `Promise.all` resolves, so old broken URLs cannot re-trigger `onError` mid-flight): drop keys no longer in `activeSet` or whose newly loaded URL differs/succeeded.
       - Update `photoUrls` in one batched state update (returning `prev` if active key set and URL values are identical so React skips unnecessary re-renders; otherwise replacing with the fresh `{ [path]: url }` map so overwritten/cropped files on disk refresh immediately).
2. **Equal-height clean Photo-mode cards (`MenuCatalogPane.tsx:566-605`):**
   - Import `Image as ImageIcon` from `lucide-react`.
   - Whenever `viewMode === 'photo'`:
     - Keep uniform `min-h-[168px]` and uniform white surface `bg-[#FFFFFF]` (instead of `bg-[#F3EADA]/65`) for sellable cards so every tile height and card surface matches across mixed rows.
     - Always render the `w-full aspect-[16/10] shrink-0 overflow-hidden bg-[#F3EADA] border-b border-[#E3D7C5]` header: render `<img ... />` when `showPhoto` is true, or a clean centered `<ImageIcon aria-hidden="true" className="w-6 h-6 text-[#6E5A4B]/45" />` fallback container when missing/broken/loading (hidden from accessibility tree so button accessible names remain unchanged).

### Task 2: Fix Keyboard Nav (`Enter` Burst Guard, `Esc` Focus Return, Conditional Search Clear) & Minor UX (`MenuCatalogPane.tsx`, `PosBilling.tsx`)
1. **Prop & handler contracts (`MenuCatalogPane.tsx:7-17`, `PosBilling.tsx:568-591, 1188-1199, 1683-1776`):**
   - Update `MenuCatalogPaneProps`:
     - `onAddItem: (item: MenuItemWithDetails) => boolean | void;` (`false` means modal opened / item blocked, do not clear search; `true` or `void` means item was added immediately).
     - `searchClearNonce?: number;` (optional counter incremented in `PosBilling` inside `VariantAddonModal.onConfirm` only when `!variantModalState.editingLocalId`, i.e., a new variant item is confirmed via **Add to Order**).
   - In `PosBilling.tsx:568-591` (`handleMenuItemClick`):
     - Gate on `if (!isItemSellable(item) || holdingRef.current || holdingOrder || movingRef.current) return false;`.
     - When `item.has_variants`: open `setVariantModalState({ item })` and **return `false`** (do NOT call `searchInputRef.current?.blur()` prematurely so `useDialogFocusTrap` captures the real trigger element — search input or menu tile — and restores focus properly on Cancel/`Esc`). Keep `PosBilling.tsx:422-426` (`useEffect([anyModalOpen])`) blurring `searchInputRef` after mount.
     - Otherwise run `addLineToCart(...)` and **return `true`**.
2. **Same-tick double-`Enter` lock & safe search clearing (`MenuCatalogPane.tsx:237-241, 309-374, 529-533`):**
   - Add `keyboardSubmitLockRef = useRef(false)` cleared via `useEffect(() => { keyboardSubmitLockRef.current = false; }, [searchQuery, filteredItems])`.
   - Gate `Enter` in both `handleSearchKeyDown` and `handleGridKeyDown` with `if (e.repeat || keyboardSubmitLockRef.current) return;`.
   - Inside `addItemFromKeyboard(item)`:
     - Check `if (!isItemSellable(item)) return;` **first** (before acquiring lock, so sold-out items never deadlock `keyboardSubmitLockRef`).
     - Set `keyboardSubmitLockRef.current = true`.
     - Call `const added = onAddItem(item);`.
     - If `added === false`, synchronously reset `keyboardSubmitLockRef.current = false;` and leave `searchQuery` and `focusedIndex` untouched.
     - Otherwise (`added !== false`): if `searchQuery` is non-empty, clear `setSearchQuery('')`, `setFocusedIndex(null)`, and return focus to `searchInputRef.current?.focus()` (wait: `setSearchQuery('')` also fires the `[searchQuery, filteredItems]` reset effect; if `searchQuery` was already `""` while browsing grid via `ArrowDown` -> `Enter`, reset `queueMicrotask(() => { keyboardSubmitLockRef.current = false; })` so consecutive grid `Enter` presses across ticks still work cleanly while same-tick double-`Enter` bursts are blocked!).
   - In `MenuCatalogPane`, add `useEffect` watching `searchClearNonce` (skipping `0` / unchanged initial value): only when `searchQuery` is non-empty, clear `setSearchQuery('')`, `setFocusedIndex(null)`, and return focus to `searchInputRef.current?.focus()` (so empty-search grid browsing keeps `focusedIndex` aligned with `useDialogFocusTrap` tile restoration!).
   - In `gridRef` `onBlur` (`MenuCatalogPane.tsx:529-533`): guard with `if (externalModalOpen) return;` so opening `VariantAddonModal` from a grid tile preserves `focusedIndex`.
3. **Fix `Esc` stranding DOM focus & `Sold Out` tile dead Arrow keys (`MenuCatalogPane.tsx:252-262`):**
   - In `handleWindowKeyDown` on `Escape`:
     - If `searchQuery`: check `const wasInGrid = gridRef.current?.contains(document.activeElement);`, call `setSearchQuery('')`, `setFocusedIndex(null)`, and if `wasInGrid`, call `searchInputRef.current?.focus()`.
     - Else if `focusedIndex !== null || gridRef.current?.contains(document.activeElement)`: call `setFocusedIndex(null)` and `searchInputRef.current?.focus()`, removing `:focus-visible` from any tile and un-stranding `gridRef` focus after Sold Out tiles.
4. **Whitespace fallback, Category strip scroll, & `From ` spacing (`MenuCatalogPane.tsx:268-290, 474-510, 636, 694`):**
   - Use `const trimmedSearch = searchQuery.trim();` at line 694 (`No menu items match "${trimmedSearch}".` vs `'No menu items in this category.'`), keeping `{searchQuery && ...}` at line 404 so accidental spaces can be cleared with `X`.
   - Category strip: replace `pr-10` with `pr-1` on `role="tablist"`; pass `e.currentTarget` from both `All` and category tab `onClick` to `handleSelectCategory(id, buttonEl)` which calls `buttonEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' })` and refreshes scroll arrow state with a tracked cleanup timer (`clearTimeout` on unmount / re-click).
   - Change `>From</span>` to `>From </span>` (`MenuCatalogPane.tsx:636`) so accessible/DOM text reads `From ₹139`.

### Task 3: Block Shortcuts Behind `Held` Popover & Deep-Link Empty Catalog Settings (`PosBilling.tsx`, `SettingsAndMenuView.tsx`, `App.tsx`)
1. **Guard `Held Takeaway Orders` popover safely (`PosBilling.tsx:283-292, 1128, 1194, 1333`):**
   - Compute `const heldPopoverOpen = channel === 'TAKEAWAY' && showHeldPopover && takeawayHeldOrders.length > 0;` and reset `showHeldPopover` to `false` in a `useEffect` whenever `channel !== 'TAKEAWAY' || takeawayHeldOrders.length === 0`.
   - Pass `externalModalOpen={anyModalOpen || heldPopoverOpen}` to `MenuCatalogPane`, include `heldPopoverOpen` in `shortcutStateRef`, and gate `handleGlobalKeyDown` (`line 1128`) on `if (s.anyModalOpen || s.heldPopoverOpen || s.holdingOrder || holdingRef.current || movingRef.current) return;` (preserving `Esc` closing the popover at line 1120).
2. **Route empty catalog `Open Settings & Menu` directly to `'menu'` tab (`SettingsAndMenuView.tsx:49, 59`, `App.tsx:94, 269-285, 367, 507, 554, 647`):**
   - Export `type SettingsTab = 'cafe' | 'menu' | 'printer' | 'backups' | 'staff';` from `SettingsAndMenuView.tsx`.
   - Update `settingsRequestedTab` state in `App.tsx` to `{ tab: SettingsTab; nonce: number } | null`, incrementing `nonce` monotonically (`(prev?.nonce ?? 0) + 1`) for both `'backups'` (`App.tsx:367`) and `'menu'` (`App.tsx:507`).
   - Update `handleSelectTab(tab: AppTab, options?: { keepRequestedSettingsTab?: boolean })`: when `tab === 'settings' && !options?.keepRequestedSettingsTab`, run `setSettingsRequestedTab(null)` before the `ownerOnly` check so normal nav-drawer navigation always opens `'cafe'`, while `<PosBilling onOpenSettings={() => { setSettingsRequestedTab((prev) => ({ tab: 'menu', nonce: (prev?.nonce ?? 0) + 1 })); handleSelectTab('settings', { keepRequestedSettingsTab: true }); }} />` routes Owner directly (or Cashier right after Owner PIN unlock) to `Menu Import & Photos`. Also clear `setSettingsRequestedTab(null)` inside `OwnerPinModal.onCancel` when `pendingOwnerTab === 'settings'`.

### Task 4: Verification (Vitest + Typecheck + Build + Re-run All 5 × 50 Playwright Tests)
1. Add Vitest specs in `apps/pos/src/renderer/__tests__/keyboardBilling.test.tsx` and `batch3Ui.test.tsx`:
   - `MenuCatalogPane` `Photo` view loads all multi-item photos without `useEffect` cancellation, invalidates stale cached URLs when `items` refreshes, renders uniform placeholder frame for photo-less items, and spaces `From ₹...`.
   - Same-tick double-`Enter` adds only `qty: 1`; `Enter` on variant item keeps search text until **Add to Order** (preserving it on Cancel/`Esc`).
   - `Esc` from grid / Sold Out tile returns DOM focus to search input cleanly (arrows never stranded on `gridRef`).
   - `F2` / `?` / `Alt+1..4` blocked while `Held Takeaway Orders` popover is open, and empty `takeawayHeldOrders` clears phantom lock.
   - Empty catalog `Open Settings & Menu` opens `Menu Import & Photos` tab directly, while nav-drawer Settings opens `Café & GST`.
   - Whitespace `"   "` in an empty category displays `"No menu items in this category."`.
2. Verify typecheck & tests & build & 5×50 Playwright checks:
   - `npx tsc -p packages/shared/tsconfig.json --noEmit`
   - `npx tsc -p apps/pos/tsconfig.json --noEmit`
   - `npx tsc -p apps/mcp/tsconfig.json --noEmit`
   - `npx tsc -p apps/relay/tsconfig.json --noEmit`
   - `@retro/shared` + `@retro/pos` renderer Vitest suites (`batch3Ui.test.tsx`, `keyboardBilling.test.tsx`, `ownerViews.test.tsx`, `posUi.test.tsx`); note if running `@retro/pos` main-process SQLite tests on Windows, rebuild `better-sqlite3` for Node first and run `npx --yes @electron/rebuild -f -w better-sqlite3 -v 33.4.11` before `electron-vite build` and Playwright Electron tests.
   - `npm --workspace=@retro/pos run build` (`electron-vite build`)
   - Re-run all 5 Playwright Electron test suites (`50 × 5 = 250` checks) verifying **50/50 pass** per agent (`250/250`, `0` failures, `0` console/page errors).
