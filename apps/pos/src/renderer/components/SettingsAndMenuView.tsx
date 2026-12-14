import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DatabaseBackup,
  Eye,
  EyeOff,
  FolderOpen,
  Layers,
  Pencil,
  Printer,
  RotateCcw,
  Save,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  formatCurrency,
  type Addon,
  type InventoryItem,
  type MenuImportPayload,
  type MenuItemVariant,
  type RestaurantSettings,
  type StaffUser,
} from '@retro/shared';
import type { CatalogData, MenuItemWithDetails, PrintJobOutcome } from '../../shared/posApi';
import { OwnerPinModal } from './OwnerPinModal';

interface SettingsAndMenuViewProps {
  ownerPin: string;
  settings: RestaurantSettings;
  catalog: CatalogData;
  onSettingsUpdated: (updated: RestaurantSettings) => void;
  onCatalogUpdated: () => Promise<void>;
  onOpenOrdersUpdated: () => Promise<void>;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onBackupCompleted?: (savedPath: string) => void;
  onStatusMessage: (msg: string) => void;
}

const MENU_PAGE_SIZE = 50;

function settingsToForm(settings: RestaurantSettings): Record<keyof RestaurantSettings, string> {
  return {
    restaurant_name: settings.restaurant_name,
    address: settings.address,
    phone: settings.phone,
    gstin: settings.gstin,
    fssai_license: settings.fssai_license,
    sac_code: settings.sac_code,
    place_of_supply: settings.place_of_supply,
    invoice_prefix: settings.invoice_prefix,
    credit_note_prefix: settings.credit_note_prefix,
    aggregator_prefix: settings.aggregator_prefix,
    business_day_cutoff_hour: String(settings.business_day_cutoff_hour),
    printer_name: settings.printer_name,
    currency_symbol: settings.currency_symbol || 'Rs.',
    logo_path: settings.logo_path,
    backup_dir: settings.backup_dir,
    backup_retention_days: String(settings.backup_retention_days),
    relay_url: settings.relay_url,
    relay_secret: settings.relay_secret,
    whatsapp_template_name: settings.whatsapp_template_name,
  };
}

function parsePositiveInteger(raw: string, min: number, max?: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < min) return null;
  if (max !== undefined && num > max) return null;
  return num;
}

function parseOptionalPaise(raw: string, fallbackPaise?: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return fallbackPaise ?? null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return Math.round(num * 100);
}

function formatCatalogError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : fallback;
  if (msg.includes('SHORT_CODE_ALREADY_EXISTS')) {
    return `Short code already exists (${msg}). Choose a unique short code or clear it.`;
  }
  return msg;
}

export function SettingsAndMenuView({
  ownerPin,
  settings,
  catalog,
  onSettingsUpdated,
  onCatalogUpdated,
  onOpenOrdersUpdated,
  onPrintResults,
  onBackupCompleted,
  onStatusMessage,
}: SettingsAndMenuViewProps) {
  const [form, setForm] = useState<Record<keyof RestaurantSettings, string>>(() =>
    settingsToForm(settings),
  );
  const [showRelaySecret, setShowRelaySecret] = useState(false);

  const [staffList, setStaffList] = useState<StaffUser[]>([]);
  const [pinTargetStaffId, setPinTargetStaffId] = useState<number>(0);
  const [newStaffPin, setNewStaffPin] = useState('');
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);

  const [testingPrint, setTestingPrint] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const testPrintLockRef = useRef(false);
  const backupLockRef = useRef(false);

  // Category & Menu Item Quick Add/Edit state
  const [newCategoryName, setNewCategoryName] = useState('');
  const [editingMenuItemId, setEditingMenuItemId] = useState<number | null>(null);
  const [menuItemCatId, setMenuItemCatId] = useState<number>(
    catalog.categories[0]?.id ?? 0,
  );
  const [menuItemName, setMenuItemName] = useState('');
  const [menuItemShortCode, setMenuItemShortCode] = useState('');
  const [menuItemDineInRs, setMenuItemDineInRs] = useState('100');
  const [menuItemTakeawayRs, setMenuItemTakeawayRs] = useState('110');
  const [menuItemSwiggyRs, setMenuItemSwiggyRs] = useState('120');
  const [menuItemZomatoRs, setMenuItemZomatoRs] = useState('120');
  const [menuItemStockItemId, setMenuItemStockItemId] = useState<string>('');
  const [menuItemAddonIds, setMenuItemAddonIds] = useState<number[]>([]);

  // Menu search, category filter & pagination
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCategoryFilter, setMenuCategoryFilter] = useState<string>('ALL');
  const [menuPage, setMenuPage] = useState(0);
  const [showAllMenuItems, setShowAllMenuItems] = useState(false);

  // Variant management modal state
  const [variantTargetItemId, setVariantTargetItemId] = useState<number | null>(null);
  const [editingVariantId, setEditingVariantId] = useState<number | null>(null);
  const [variantName, setVariantName] = useState('');
  const [variantDineInRs, setVariantDineInRs] = useState('');
  const [variantTakeawayRs, setVariantTakeawayRs] = useState('');
  const [variantSwiggyRs, setVariantSwiggyRs] = useState('');
  const [variantZomatoRs, setVariantZomatoRs] = useState('');
  const [variantStockItemId, setVariantStockItemId] = useState<string>('');
  const [variantIsActive, setVariantIsActive] = useState(true);
  const [variantError, setVariantError] = useState<string | null>(null);

  // Add-ons CRUD state
  const [editingAddonId, setEditingAddonId] = useState<number | null>(null);
  const [addonName, setAddonName] = useState('');
  const [addonPriceRs, setAddonPriceRs] = useState('20');
  const [addonStockItemId, setAddonStockItemId] = useState<string>('');
  const [addonIsGlobal, setAddonIsGlobal] = useState(false);
  const [addonIsActive, setAddonIsActive] = useState(true);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [ownerActionModal, setOwnerActionModal] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: (pin: string) => Promise<void>;
  } | null>(null);

  useEffect(() => {
    setForm(settingsToForm(settings));
  }, [settings]);

  useEffect(() => {
    if (typeof window.posApi.getOwnerSettings !== 'function') return;
    let cancelled = false;
    void window.posApi
      .getOwnerSettings(ownerPin)
      .then((full) => {
        if (!cancelled) {
          setForm(settingsToForm(full));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to load owner settings');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ownerPin]);

  useEffect(() => {
    if (catalog.categories.length === 0) {
      setMenuItemCatId(0);
      return;
    }
    setMenuItemCatId((prev) =>
      catalog.categories.some((c) => c.id === prev) ? prev : catalog.categories[0].id,
    );
  }, [catalog.categories]);

  useEffect(() => {
    let cancelled = false;
    void window.posApi
      .listStaff(ownerPin)
      .then((list) => {
        if (cancelled) return;
        setStaffList(list);
        if (list.length > 0) {
          setPinTargetStaffId((prev) =>
            list.some((s) => s.id === prev) ? prev : list[0].id,
          );
        } else {
          setPinTargetStaffId(0);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to load staff users');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ownerPin]);

  useEffect(() => {
    if (typeof window.posApi.getInventorySummary !== 'function') return;
    let cancelled = false;
    void window.posApi
      .getInventorySummary(ownerPin)
      .then((summary) => {
        if (!cancelled) {
          setInventoryItems(summary.items);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(err instanceof Error ? err.message : 'Failed to load inventory items');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ownerPin]);

  useEffect(() => {
    setMenuPage(0);
  }, [menuSearch, menuCategoryFilter]);

  const inventoryById = useMemo(
    () => new Map(inventoryItems.map((inv) => [inv.id, inv])),
    [inventoryItems],
  );

  const filteredMenuItems = useMemo(() => {
    const query = menuSearch.trim().toLowerCase();
    const catId = menuCategoryFilter === 'ALL' ? null : Number(menuCategoryFilter);
    return catalog.items.filter((item) => {
      if (catId !== null && item.category_id !== catId) return false;
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        (item.short_code?.toLowerCase().includes(query) ?? false)
      );
    });
  }, [catalog.items, menuCategoryFilter, menuSearch]);

  const totalPages = Math.max(1, Math.ceil(filteredMenuItems.length / MENU_PAGE_SIZE));
  const safeMenuPage = Math.min(menuPage, totalPages - 1);
  const displayedMenuItems = showAllMenuItems
    ? filteredMenuItems
    : filteredMenuItems.slice(
        safeMenuPage * MENU_PAGE_SIZE,
        (safeMenuPage + 1) * MENU_PAGE_SIZE,
      );

  const variantTargetItem = useMemo(
    () => catalog.items.find((i) => i.id === variantTargetItemId) ?? null,
    [catalog.items, variantTargetItemId],
  );

  const currencySymbol = form.currency_symbol || 'Rs.';
  const selectedStaffExists = staffList.some((s) => s.id === pinTargetStaffId);

  function updateField(key: keyof RestaurantSettings, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function validateSettingsForm(): string | null {
    if (!form.restaurant_name.trim()) {
      return 'Restaurant name is required.';
    }
    if (!form.printer_name.trim()) {
      return 'Windows printer name is required.';
    }
    if (parsePositiveInteger(form.business_day_cutoff_hour, 0, 23) === null) {
      return 'Business day cutoff hour must be an integer between 0 and 23.';
    }
    if (parsePositiveInteger(form.backup_retention_days, 1) === null) {
      return 'Backup retention days must be an integer of at least 1.';
    }
    return null;
  }

  function resetMenuItemForm() {
    setEditingMenuItemId(null);
    setMenuItemCatId(catalog.categories[0]?.id ?? 0);
    setMenuItemName('');
    setMenuItemShortCode('');
    setMenuItemDineInRs('100');
    setMenuItemTakeawayRs('110');
    setMenuItemSwiggyRs('120');
    setMenuItemZomatoRs('120');
    setMenuItemStockItemId('');
    setMenuItemAddonIds([]);
  }

  function startEditMenuItem(item: MenuItemWithDetails) {
    setErrorBanner(null);
    setEditingMenuItemId(item.id);
    setMenuItemCatId(item.category_id);
    setMenuItemName(item.name);
    setMenuItemShortCode(item.short_code ?? '');
    setMenuItemDineInRs(String(item.dine_in_price_paise / 100));
    setMenuItemTakeawayRs(String(item.takeaway_price_paise / 100));
    setMenuItemSwiggyRs(String(item.swiggy_price_paise / 100));
    setMenuItemZomatoRs(String(item.zomato_price_paise / 100));
    setMenuItemStockItemId(item.stock_item_id ? String(item.stock_item_id) : '');
    setMenuItemAddonIds(item.addonIds);
  }

  function toggleMenuItemAddon(addonId: number) {
    setMenuItemAddonIds((prev) =>
      prev.includes(addonId) ? prev.filter((id) => id !== addonId) : [...prev, addonId],
    );
  }

  function openVariantManager(item: MenuItemWithDetails) {
    setVariantTargetItemId(item.id);
    resetVariantForm();
  }

  function resetVariantForm() {
    setEditingVariantId(null);
    setVariantName('');
    setVariantDineInRs('');
    setVariantTakeawayRs('');
    setVariantSwiggyRs('');
    setVariantZomatoRs('');
    setVariantStockItemId('');
    setVariantIsActive(true);
    setVariantError(null);
  }

  function startEditVariant(variant: MenuItemVariant) {
    setEditingVariantId(variant.id);
    setVariantName(variant.name);
    setVariantDineInRs(String(variant.dine_in_price_paise / 100));
    setVariantTakeawayRs(String(variant.takeaway_price_paise / 100));
    setVariantSwiggyRs(String(variant.swiggy_price_paise / 100));
    setVariantZomatoRs(String(variant.zomato_price_paise / 100));
    setVariantStockItemId(variant.stock_item_id ? String(variant.stock_item_id) : '');
    setVariantIsActive(variant.is_active);
    setVariantError(null);
  }

  function resetAddonForm() {
    setEditingAddonId(null);
    setAddonName('');
    setAddonPriceRs('20');
    setAddonStockItemId('');
    setAddonIsGlobal(false);
    setAddonIsActive(true);
  }

  function startEditAddon(addon: Addon) {
    setErrorBanner(null);
    setEditingAddonId(addon.id);
    setAddonName(addon.name);
    setAddonPriceRs(String(addon.price_paise / 100));
    setAddonStockItemId(addon.stock_item_id ? String(addon.stock_item_id) : '');
    setAddonIsGlobal(addon.is_global);
    setAddonIsActive(addon.is_active);
  }

  async function handleBrowseLogo() {
    setErrorBanner(null);
    try {
      const picked = await window.posApi.selectFile([
        { name: 'Monochrome BMP Logo', extensions: ['bmp'] },
      ]);
      if (picked) {
        updateField('logo_path', picked.path);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to select logo file');
    }
  }

  async function handleBrowseBackupDir() {
    setErrorBanner(null);
    try {
      const dir = await window.posApi.selectFolder(form.backup_dir || undefined);
      if (dir) {
        updateField('backup_dir', dir);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to select backup folder');
    }
  }

  async function handleTestPrint() {
    if (testingPrint || testPrintLockRef.current) return;
    testPrintLockRef.current = true;
    setTestingPrint(true);
    setErrorBanner(null);
    try {
      const res = await window.posApi.testPrint();
      onPrintResults(res);
      const allOk = res.every((r) => r.ok);
      onStatusMessage(
        allOk ? 'Test Bill + KOT sent to printer' : 'Test print queued with printer error',
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Test print failed');
    } finally {
      testPrintLockRef.current = false;
      setTestingPrint(false);
    }
  }

  async function handleBackupNow() {
    if (backingUp || backupLockRef.current) return;
    setErrorBanner(null);
    const retention = parsePositiveInteger(form.backup_retention_days, 1);
    if (retention === null) {
      setErrorBanner('Backup retention days must be an integer of at least 1.');
      return;
    }

    backupLockRef.current = true;
    setBackingUp(true);
    try {
      const savedPath = await window.posApi.runBackupNow(
        ownerPin,
        form.backup_dir.trim() || undefined,
        retention,
      );
      onBackupCompleted?.(savedPath);
      onStatusMessage(`Backup created: ${savedPath}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Backup failed');
    } finally {
      backupLockRef.current = false;
      setBackingUp(false);
    }
  }

  function handleSaveSettingsClick() {
    setErrorBanner(null);
    const validationError = validateSettingsForm();
    if (validationError) {
      setErrorBanner(validationError);
      return;
    }

    setOwnerActionModal({
      title: 'Save Restaurant Settings',
      description: 'Enter Owner PIN to save settings changes.',
      confirmLabel: 'Save Settings',
      onConfirm: async (pin) => {
        const updated = await window.posApi.updateSettings(form, pin);
        setForm(settingsToForm(updated));
        onSettingsUpdated(updated);
        setOwnerActionModal(null);
        onStatusMessage('Settings saved');
      },
    });
  }

  function handleSaveMenuItemClick() {
    setErrorBanner(null);
    if (catalog.categories.length === 0) {
      setErrorBanner('Create at least one category before adding a menu item.');
      return;
    }
    const trimmedName = menuItemName.trim();
    if (!trimmedName) {
      setErrorBanner('Menu item name is required.');
      return;
    }

    const dineIn = parseOptionalPaise(menuItemDineInRs);
    if (dineIn === null) {
      setErrorBanner('Dine-In price must be a valid non-negative number.');
      return;
    }
    const takeaway = parseOptionalPaise(menuItemTakeawayRs, dineIn);
    if (takeaway === null) {
      setErrorBanner('Takeaway price must be a valid non-negative number.');
      return;
    }
    const swiggy = parseOptionalPaise(menuItemSwiggyRs, takeaway);
    if (swiggy === null) {
      setErrorBanner('Swiggy price must be a valid non-negative number.');
      return;
    }
    const zomato = parseOptionalPaise(menuItemZomatoRs, swiggy);
    if (zomato === null) {
      setErrorBanner('Zomato price must be a valid non-negative number.');
      return;
    }

    const normalizedShortCode = menuItemShortCode.trim().toUpperCase();
    if (normalizedShortCode) {
      const clash = catalog.items.find(
        (existing) =>
          existing.id !== editingMenuItemId &&
          (existing.short_code ?? '').toUpperCase() === normalizedShortCode,
      );
      if (clash) {
        setErrorBanner(
          `Short code "${normalizedShortCode}" is already used by "${clash.name}" (SHORT_CODE_ALREADY_EXISTS).`,
        );
        return;
      }
    }

    const stockItemId = menuItemStockItemId ? Number(menuItemStockItemId) : null;
    const isEditing = editingMenuItemId !== null;

    setOwnerActionModal({
      title: isEditing ? 'Update Menu Item' : 'Add Menu Item',
      description: `Save "${trimmedName}" to catalog`,
      confirmLabel: isEditing ? 'Update Menu Item' : 'Save Menu Item',
      onConfirm: async (pin) => {
        try {
          await window.posApi.upsertMenuItem({
            id: editingMenuItemId ?? undefined,
            categoryId: menuItemCatId,
            name: trimmedName,
            shortCode: normalizedShortCode || null,
            dineInPricePaise: dineIn,
            takeawayPricePaise: takeaway,
            swiggyPricePaise: swiggy,
            zomatoPricePaise: zomato,
            stockItemId,
            addonIds: menuItemAddonIds,
            isAvailable: true,
            ownerPin: pin,
          });
        } catch (err) {
          throw new Error(formatCatalogError(err, 'Failed to save menu item'));
        }
        resetMenuItemForm();
        await onCatalogUpdated();
        setOwnerActionModal(null);
        onStatusMessage(isEditing ? 'Menu item updated' : 'Menu item saved');
      },
    });
  }

  function handleSaveVariantClick() {
    if (!variantTargetItem) return;
    setVariantError(null);

    const trimmedName = variantName.trim();
    if (!trimmedName) {
      setVariantError('Variant name is required.');
      return;
    }
    const dineIn = parseOptionalPaise(variantDineInRs);
    if (dineIn === null) {
      setVariantError('Variant Dine-In price must be a valid non-negative number.');
      return;
    }
    const takeaway = parseOptionalPaise(variantTakeawayRs, dineIn);
    if (takeaway === null) {
      setVariantError('Variant Takeaway price must be a valid non-negative number.');
      return;
    }
    const swiggy = parseOptionalPaise(variantSwiggyRs, takeaway);
    if (swiggy === null) {
      setVariantError('Variant Swiggy price must be a valid non-negative number.');
      return;
    }
    const zomato = parseOptionalPaise(variantZomatoRs, swiggy);
    if (zomato === null) {
      setVariantError('Variant Zomato price must be a valid non-negative number.');
      return;
    }

    const stockItemId = variantStockItemId ? Number(variantStockItemId) : null;
    const targetItemId = variantTargetItem.id;
    const isEditing = editingVariantId !== null;

    setOwnerActionModal({
      title: isEditing ? 'Update Variant' : 'Add Variant',
      description: `Save variant "${trimmedName}" for "${variantTargetItem.name}".`,
      confirmLabel: isEditing ? 'Update Variant' : 'Save Variant',
      onConfirm: async (pin) => {
        await window.posApi.upsertMenuItemVariant({
          id: editingVariantId ?? undefined,
          menuItemId: targetItemId,
          name: trimmedName,
          dineInPricePaise: dineIn,
          takeawayPricePaise: takeaway,
          swiggyPricePaise: swiggy,
          zomatoPricePaise: zomato,
          stockItemId,
          isActive: variantIsActive,
          ownerPin: pin,
        });
        resetVariantForm();
        await onCatalogUpdated();
        setOwnerActionModal(null);
        onStatusMessage(`Variant "${trimmedName}" saved`);
      },
    });
  }

  function handleSaveAddonClick() {
    setErrorBanner(null);
    const trimmedName = addonName.trim();
    if (!trimmedName) {
      setErrorBanner('Add-on name is required.');
      return;
    }
    const pricePaise = parseOptionalPaise(addonPriceRs);
    if (pricePaise === null) {
      setErrorBanner('Add-on price must be a valid non-negative number.');
      return;
    }

    const stockItemId = addonStockItemId ? Number(addonStockItemId) : null;
    const isEditing = editingAddonId !== null;

    setOwnerActionModal({
      title: isEditing ? 'Update Add-on' : 'Add New Add-on',
      description: `Save add-on "${trimmedName}".`,
      confirmLabel: isEditing ? 'Update Add-on' : 'Save Add-on',
      onConfirm: async (pin) => {
        await window.posApi.upsertAddon({
          id: editingAddonId ?? undefined,
          name: trimmedName,
          pricePaise,
          stockItemId,
          isGlobal: addonIsGlobal,
          isActive: addonIsActive,
          ownerPin: pin,
        });
        resetAddonForm();
        await onCatalogUpdated();
        setOwnerActionModal(null);
        onStatusMessage(`Add-on "${trimmedName}" saved`);
      },
    });
  }

  async function handleImportMenuFile() {
    setErrorBanner(null);
    let picked: { path: string; contentText?: string } | null = null;
    try {
      picked = await window.posApi.selectFile([
        { name: 'Menu JSON or CSV', extensions: ['json', 'csv'] },
      ]);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to open menu file');
      return;
    }

    if (!picked) return;

    if (picked.contentText === undefined || !picked.contentText.trim()) {
      setErrorBanner(`Selected menu file "${picked.path}" is empty or could not be read.`);
      return;
    }

    const isJson = picked.path.toLowerCase().endsWith('.json');
    const contentText = picked.contentText;
    let parsedJson: MenuImportPayload | null = null;

    if (isJson) {
      try {
        parsedJson = JSON.parse(contentText) as MenuImportPayload;
      } catch (err) {
        setErrorBanner(
          err instanceof Error ? `Invalid menu JSON: ${err.message}` : 'Invalid menu JSON file',
        );
        return;
      }
    }

    setOwnerActionModal({
      title: 'Authorize Menu Import',
      description: isJson
        ? `Warning: JSON import replaces the active menu and deactivates any omitted categories, items, and add-ons. Enter Owner PIN to import "${picked.path}".`
        : `Enter Owner PIN to import CSV menu from "${picked.path}".`,
      confirmLabel: 'Import Menu',
      onConfirm: async (pin) => {
        const stats = isJson
          ? await window.posApi.importMenuFromJson(parsedJson as MenuImportPayload, pin)
          : await window.posApi.importMenuFromCsv(contentText, pin);

        await onCatalogUpdated();
        setOwnerActionModal(null);
        onStatusMessage(
          `Imported ${stats.itemsCount} items (${stats.categoriesCount} categories, ${stats.variantsCount} variants)`,
        );
      },
    });
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-6">
      {errorBanner && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-4 py-2.5 text-xs text-rose-300"
        >
          {errorBanner}
        </div>
      )}

      {/* Restaurant, Printer & Backup Settings */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Restaurant, Printer & Backup Settings</h2>
            <p className="text-xs text-slate-400">
              Configure GST/invoicing prefixes, business-day cutoff, ATPOS HL-300 printer, WhatsApp relay, and backups.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={testingPrint}
              onClick={() => void handleTestPrint()}
              className="px-3.5 py-2 rounded-xl border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-50 text-xs font-bold text-sky-300 flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              {testingPrint ? 'Printing...' : 'Test Print Bill + KOT'}
            </button>
            <button
              type="button"
              disabled={backingUp}
              onClick={() => void handleBackupNow()}
              className="px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 text-xs font-bold text-emerald-300 flex items-center gap-1.5"
            >
              <DatabaseBackup className="w-4 h-4" />
              {backingUp ? 'Backing Up...' : 'Backup Now'}
            </button>
            <button
              type="button"
              onClick={handleSaveSettingsClick}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" /> Save Settings
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label htmlFor="set-restaurant-name" className="block text-slate-300 mb-1">
              Restaurant Name
            </label>
            <input
              id="set-restaurant-name"
              type="text"
              value={form.restaurant_name}
              onChange={(e) => updateField('restaurant_name', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-phone" className="block text-slate-300 mb-1">
              Phone
            </label>
            <input
              id="set-phone"
              type="text"
              value={form.phone}
              onChange={(e) => updateField('phone', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-address" className="block text-slate-300 mb-1">
              Address
            </label>
            <input
              id="set-address"
              type="text"
              value={form.address}
              onChange={(e) => updateField('address', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label htmlFor="set-gstin" className="block text-slate-300 mb-1">
              GSTIN
            </label>
            <input
              id="set-gstin"
              type="text"
              value={form.gstin}
              onChange={(e) => updateField('gstin', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-fssai" className="block text-slate-300 mb-1">
              FSSAI License
            </label>
            <input
              id="set-fssai"
              type="text"
              value={form.fssai_license}
              onChange={(e) => updateField('fssai_license', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-sac-code" className="block text-slate-300 mb-1">
              SAC Code
            </label>
            <input
              id="set-sac-code"
              type="text"
              value={form.sac_code}
              onChange={(e) => updateField('sac_code', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label htmlFor="set-pos" className="block text-slate-300 mb-1">
              Place of Supply
            </label>
            <input
              id="set-pos"
              type="text"
              value={form.place_of_supply}
              onChange={(e) => updateField('place_of_supply', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-invoice-prefix" className="block text-slate-300 mb-1">
              Invoice Prefix
            </label>
            <input
              id="set-invoice-prefix"
              type="text"
              value={form.invoice_prefix}
              onChange={(e) => updateField('invoice_prefix', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-cn-prefix" className="block text-slate-300 mb-1">
              Credit Note Prefix
            </label>
            <input
              id="set-cn-prefix"
              type="text"
              value={form.credit_note_prefix}
              onChange={(e) => updateField('credit_note_prefix', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label htmlFor="set-agg-prefix" className="block text-slate-300 mb-1">
              Aggregator Prefix
            </label>
            <input
              id="set-agg-prefix"
              type="text"
              value={form.aggregator_prefix}
              onChange={(e) => updateField('aggregator_prefix', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-cutoff-hour" className="block text-slate-300 mb-1">
              Business Day Cutoff Hour (0–23)
            </label>
            <input
              id="set-cutoff-hour"
              type="number"
              min="0"
              max="23"
              step="1"
              value={form.business_day_cutoff_hour}
              onChange={(e) => updateField('business_day_cutoff_hour', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-printer-name" className="block text-slate-300 mb-1">
              Windows Printer Name
            </label>
            <input
              id="set-printer-name"
              type="text"
              value={form.printer_name}
              onChange={(e) => updateField('printer_name', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-slate-300 mb-1">Currency Symbol (Receipt & UI)</label>
            <div className="flex gap-2">
              {(['Rs.', '₹'] as const).map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => updateField('currency_symbol', sym)}
                  className={`flex-1 py-2 rounded-lg border font-bold ${
                    form.currency_symbol === sym
                      ? 'border-amber-500 bg-amber-500/20 text-amber-300'
                      : 'border-slate-700 bg-slate-950 text-slate-300'
                  }`}
                >
                  {sym}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="set-logo-path" className="block text-slate-300 mb-1">
              1-Bit Monochrome BMP Logo Path
            </label>
            <div className="flex gap-1.5">
              <input
                id="set-logo-path"
                type="text"
                value={form.logo_path}
                onChange={(e) => updateField('logo_path', e.target.value)}
                placeholder="C:\RetroPOS\logo.bmp"
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
              <button
                type="button"
                aria-label="Browse logo file"
                onClick={() => void handleBrowseLogo()}
                className="px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="set-backup-retention" className="block text-slate-300 mb-1">
              Backup Retention (Days)
            </label>
            <input
              id="set-backup-retention"
              type="number"
              min="1"
              step="1"
              value={form.backup_retention_days}
              onChange={(e) => updateField('backup_retention_days', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="set-backup-dir" className="block text-slate-300 mb-1">
              SQLite Backup Folder
            </label>
            <div className="flex gap-1.5">
              <input
                id="set-backup-dir"
                type="text"
                value={form.backup_dir}
                onChange={(e) => updateField('backup_dir', e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
              <button
                type="button"
                aria-label="Browse backup folder"
                onClick={() => void handleBrowseBackupDir()}
                className="px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="set-relay-url" className="block text-slate-300 mb-1">
              WhatsApp Relay URL
            </label>
            <input
              id="set-relay-url"
              type="text"
              value={form.relay_url}
              onChange={(e) => updateField('relay_url', e.target.value)}
              placeholder="https://relay.example.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label htmlFor="set-relay-secret" className="block text-slate-300 mb-1">
              WhatsApp Relay Secret
            </label>
            <div className="flex gap-1.5">
              <input
                id="set-relay-secret"
                type={showRelaySecret ? 'text' : 'password'}
                value={form.relay_secret}
                onChange={(e) => updateField('relay_secret', e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
              <button
                type="button"
                aria-label={showRelaySecret ? 'Hide relay secret' : 'Show relay secret'}
                onClick={() => setShowRelaySecret((prev) => !prev)}
                className="px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                {showRelaySecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="set-whatsapp-template" className="block text-slate-300 mb-1">
              WhatsApp Template Name
            </label>
            <input
              id="set-whatsapp-template"
              type="text"
              value={form.whatsapp_template_name}
              onChange={(e) => updateField('whatsapp_template_name', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
        </div>
      </section>

      {/* Menu Importer & CRUD */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Menu Management & Importer</h2>
            <p className="text-xs text-slate-400">
              {catalog.categories.length} categories • {catalog.items.length} menu items •{' '}
              {catalog.addons.length} add-ons loaded.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleImportMenuFile()}
            className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
          >
            <Upload className="w-4 h-4" /> Import Menu JSON / CSV
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
          {/* Quick Add Category */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <h3 className="font-bold text-slate-200">Quick Add Category</h3>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="New category name"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="Category name"
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
              />
              <button
                type="button"
                disabled={!newCategoryName.trim()}
                onClick={() =>
                  setOwnerActionModal({
                    title: 'Add / Update Category',
                    description: `Create category "${newCategoryName.trim()}"`,
                    confirmLabel: 'Save Category',
                    onConfirm: async (pin) => {
                      await window.posApi.upsertCategory({
                        name: newCategoryName.trim(),
                        ownerPin: pin,
                      });
                      setNewCategoryName('');
                      await onCatalogUpdated();
                      setOwnerActionModal(null);
                      onStatusMessage('Category saved');
                    },
                  })
                }
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 font-semibold text-white"
              >
                Add
              </button>
            </div>
          </div>

          {/* Quick Add / Edit Menu Item */}
          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-slate-200">
                {editingMenuItemId !== null ? 'Edit Menu Item' : 'Quick Add Menu Item'}
              </h3>
              {editingMenuItemId !== null && (
                <button
                  type="button"
                  onClick={resetMenuItemForm}
                  className="text-slate-400 hover:text-white underline"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label htmlFor="menu-cat-select" className="block text-[11px] text-slate-400 mb-1">
                  Category
                </label>
                <select
                  id="menu-cat-select"
                  value={menuItemCatId}
                  onChange={(e) => setMenuItemCatId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                >
                  {catalog.categories.length === 0 && <option value={0}>No categories</option>}
                  {catalog.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="menu-item-name" className="block text-[11px] text-slate-400 mb-1">
                  Item Name
                </label>
                <input
                  id="menu-item-name"
                  type="text"
                  value={menuItemName}
                  onChange={(e) => setMenuItemName(e.target.value)}
                  placeholder="Item name"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="menu-item-code" className="block text-[11px] text-slate-400 mb-1">
                  Short Code
                </label>
                <input
                  id="menu-item-code"
                  type="text"
                  value={menuItemShortCode}
                  onChange={(e) => setMenuItemShortCode(e.target.value)}
                  placeholder="e.g. CCF"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="menu-item-stock" className="block text-[11px] text-slate-400 mb-1">
                  Linked Stock Item
                </label>
                <select
                  id="menu-item-stock"
                  value={menuItemStockItemId}
                  onChange={(e) => setMenuItemStockItemId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                >
                  <option value="">None (Manual / No Link)</option>
                  {inventoryItems.map((inv) => (
                    <option key={inv.id} value={String(inv.id)}>
                      {inv.name} ({inv.tracking_mode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="menu-dinein-price" className="block text-[11px] text-slate-400 mb-1">
                  Dine-In ({currencySymbol})
                </label>
                <input
                  id="menu-dinein-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={menuItemDineInRs}
                  onChange={(e) => setMenuItemDineInRs(e.target.value)}
                  placeholder="Dine-In"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="menu-takeaway-price"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Takeaway ({currencySymbol})
                </label>
                <input
                  id="menu-takeaway-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={menuItemTakeawayRs}
                  onChange={(e) => setMenuItemTakeawayRs(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="menu-swiggy-price" className="block text-[11px] text-slate-400 mb-1">
                  Swiggy ({currencySymbol})
                </label>
                <input
                  id="menu-swiggy-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={menuItemSwiggyRs}
                  onChange={(e) => setMenuItemSwiggyRs(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label htmlFor="menu-zomato-price" className="block text-[11px] text-slate-400 mb-1">
                  Zomato ({currencySymbol})
                </label>
                <input
                  id="menu-zomato-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={menuItemZomatoRs}
                  onChange={(e) => setMenuItemZomatoRs(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
                />
              </div>
            </div>

            {catalog.addons.length > 0 && (
              <div>
                <div className="text-[11px] text-slate-400 mb-1.5">Allowed Add-ons</div>
                <div className="flex flex-wrap gap-2">
                  {catalog.addons.map((addon) => {
                    const checked = menuItemAddonIds.includes(addon.id);
                    return (
                      <label
                        key={addon.id}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 cursor-pointer ${
                          checked
                            ? 'border-amber-500 bg-amber-500/15 text-amber-200'
                            : 'border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMenuItemAddon(addon.id)}
                          className="accent-amber-500"
                        />
                        <span>
                          {addon.name} ({formatCurrency(addon.price_paise, currencySymbol)})
                          {addon.is_global ? ' • Global' : ''}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!menuItemName.trim()}
                onClick={handleSaveMenuItemClick}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 font-bold text-slate-950"
              >
                {editingMenuItemId !== null ? 'Update Menu Item' : 'Add Menu Item'}
              </button>
            </div>
          </div>
        </div>

        {/* Search, Filter & Pagination Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-1 min-w-[240px] items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search catalog items"
                value={menuSearch}
                onChange={(e) => setMenuSearch(e.target.value)}
                placeholder="Search by item name or short code..."
                className="w-full min-w-0 rounded-lg border border-slate-700 bg-slate-950 pl-8 pr-3 py-1.5 text-white"
              />
            </div>
            <select
              aria-label="Filter menu by category"
              value={menuCategoryFilter}
              onChange={(e) => setMenuCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="ALL">All Categories ({catalog.items.length})</option>
              {catalog.categories.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2 text-slate-300">
            <span>
              Showing {displayedMenuItems.length} of {filteredMenuItems.length}
            </span>
            {!showAllMenuItems && totalPages > 1 && (
              <>
                <button
                  type="button"
                  disabled={safeMenuPage === 0}
                  onClick={() => setMenuPage((p) => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900 disabled:opacity-40"
                >
                  Prev
                </button>
                <span>
                  Page {safeMenuPage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safeMenuPage >= totalPages - 1}
                  onClick={() => setMenuPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-900 disabled:opacity-40"
                >
                  Next
                </button>
              </>
            )}
            {filteredMenuItems.length > MENU_PAGE_SIZE && (
              <button
                type="button"
                onClick={() => setShowAllMenuItems((prev) => !prev)}
                className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-amber-300 font-semibold"
              >
                {showAllMenuItems ? 'Paginate (50/page)' : `Show All (${filteredMenuItems.length})`}
              </button>
            )}
          </div>
        </div>

        {/* Menu availability & actions table */}
        <div className="max-h-80 overflow-auto rounded-xl border border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2 text-right">Dine-In</th>
                <th className="px-3 py-2 text-right">Takeaway</th>
                <th className="px-3 py-2 text-right">Swiggy/Zomato</th>
                <th className="px-3 py-2 text-right">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {displayedMenuItems.map((item) => {
                const linkedStock = item.stock_item_id
                  ? inventoryById.get(item.stock_item_id)
                  : undefined;
                return (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-amber-300">{item.short_code ?? '-'}</td>
                    <td className="px-3 py-2 text-white">
                      <div>{item.name}</div>
                      {(linkedStock || item.variants.length > 0) && (
                        <div className="text-[10px] text-slate-400">
                          {linkedStock ? `Stock: ${linkedStock.name}` : ''}
                          {linkedStock && item.variants.length > 0 ? ' • ' : ''}
                          {item.variants.length > 0 ? `${item.variants.length} variants` : ''}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatCurrency(item.dine_in_price_paise, currencySymbol)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatCurrency(item.takeaway_price_paise, currencySymbol)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {formatCurrency(item.swiggy_price_paise, currencySymbol)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() =>
                          setOwnerActionModal({
                            title: 'Toggle Item Availability',
                            description: `Mark "${item.name}" as ${
                              item.is_available ? 'Out of Stock' : 'Available'
                            }?`,
                            confirmLabel: 'Confirm',
                            onConfirm: async (pin) => {
                              await window.posApi.toggleMenuItemAvailability(
                                item.id,
                                !item.is_available,
                                pin,
                              );
                              await onCatalogUpdated();
                              setOwnerActionModal(null);
                            },
                          })
                        }
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          item.is_available
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {item.is_available ? 'Available' : 'Unavailable'}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => startEditMenuItem(item)}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3 h-3" /> Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => openVariantManager(item)}
                          className="px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 inline-flex items-center gap-1"
                        >
                          <Layers className="w-3 h-3" /> Variants ({item.variants.length})
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {displayedMenuItems.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-8 text-center text-slate-500">
                    No menu items match the current search/filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Add-ons Management */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-slate-200">
              {editingAddonId !== null ? 'Edit Add-on' : 'Add-ons Management'}
            </h3>
            {editingAddonId !== null && (
              <button
                type="button"
                onClick={resetAddonForm}
                className="text-slate-400 hover:text-white underline"
              >
                Cancel Add-on Edit
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
            <div>
              <label htmlFor="addon-name-input" className="block text-[11px] text-slate-400 mb-1">
                Add-on Name
              </label>
              <input
                id="addon-name-input"
                type="text"
                value={addonName}
                onChange={(e) => setAddonName(e.target.value)}
                placeholder="e.g. Extra Cheese"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
            </div>
            <div>
              <label htmlFor="addon-price-input" className="block text-[11px] text-slate-400 mb-1">
                Price ({currencySymbol})
              </label>
              <input
                id="addon-price-input"
                type="number"
                min="0"
                step="0.01"
                value={addonPriceRs}
                onChange={(e) => setAddonPriceRs(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
            </div>
            <div>
              <label htmlFor="addon-stock-select" className="block text-[11px] text-slate-400 mb-1">
                Linked Stock Item
              </label>
              <select
                id="addon-stock-select"
                value={addonStockItemId}
                onChange={(e) => setAddonStockItemId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              >
                <option value="">None</option>
                {inventoryItems.map((inv) => (
                  <option key={inv.id} value={String(inv.id)}>
                    {inv.name} ({inv.tracking_mode})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5 py-1">
              <label className="inline-flex items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={addonIsGlobal}
                  onChange={(e) => setAddonIsGlobal(e.target.checked)}
                  className="accent-amber-500"
                />
                Global add-on
              </label>
              {editingAddonId !== null && (
                <label className="inline-flex items-center gap-1.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={addonIsActive}
                    onChange={(e) => setAddonIsActive(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Active
                </label>
              )}
            </div>
            <div>
              <button
                type="button"
                disabled={!addonName.trim()}
                onClick={handleSaveAddonClick}
                className="w-full px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 font-semibold text-white"
              >
                {editingAddonId !== null ? 'Update Add-on' : 'Save Add-on'}
              </button>
            </div>
          </div>

          {catalog.addons.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {catalog.addons.map((addon) => {
                const stock = addon.stock_item_id
                  ? inventoryById.get(addon.stock_item_id)
                  : undefined;
                return (
                  <div
                    key={addon.id}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5"
                  >
                    <span className="text-slate-200 font-medium">{addon.name}</span>
                    <span className="text-amber-300">
                      {formatCurrency(addon.price_paise, currencySymbol)}
                    </span>
                    {addon.is_global && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        Global
                      </span>
                    )}
                    {stock && (
                      <span className="text-[10px] text-slate-400">Stock: {stock.name}</span>
                    )}
                    <button
                      type="button"
                      onClick={() => startEditAddon(addon)}
                      className="text-sky-300 hover:text-sky-200 font-semibold"
                    >
                      Edit
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Staff PINs & Launch-Day Reset */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3 text-xs">
          <h3 className="text-base font-bold text-white">Staff PIN Management</h3>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Select staff member"
              value={pinTargetStaffId}
              disabled={staffList.length === 0}
              onChange={(e) => setPinTargetStaffId(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white disabled:opacity-50"
            >
              {staffList.length === 0 && <option value={0}>No active staff</option>}
              {staffList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.role})
                </option>
              ))}
            </select>
            <input
              type="password"
              inputMode="numeric"
              value={newStaffPin}
              onChange={(e) => setNewStaffPin(e.target.value)}
              placeholder="New 4-8 digit PIN"
              className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <button
              type="button"
              disabled={!selectedStaffExists || !/^\d{4,8}$/.test(newStaffPin)}
              onClick={() =>
                setOwnerActionModal({
                  title: 'Update Staff PIN',
                  description: 'Authorize PIN update with current Owner PIN.',
                  confirmLabel: 'Update PIN',
                  onConfirm: async (pin) => {
                    await window.posApi.updateStaffPin(pinTargetStaffId, newStaffPin, pin);
                    setNewStaffPin('');
                    setOwnerActionModal(null);
                    onStatusMessage('Staff PIN updated');
                  },
                })
              }
              className="px-4 py-2 rounded-lg bg-amber-500 disabled:opacity-40 font-bold text-slate-950"
            >
              Change PIN
            </button>
          </div>
          {staffList.length === 0 && (
            <p className="text-[11px] text-slate-400">No active staff users loaded.</p>
          )}
        </section>

        <section className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-5 space-y-3 text-xs">
          <h3 className="text-base font-bold text-rose-300">Launch Day Reset</h3>
          <p className="text-slate-400">
            Deletes all test orders, KOTs, payments, credit notes, and resets invoice/token
            counters while preserving menu, settings, staff PINs, and inventory quantities.
          </p>
          <button
            type="button"
            onClick={() =>
              setOwnerActionModal({
                title: 'Reset Test Orders for Launch Day',
                description:
                  'This permanently clears all orders, KOTs, payments, and invoice counters. Menu, staff, settings, and inventory remain intact.',
                confirmLabel: 'Reset All Test Orders',
                onConfirm: async (pin) => {
                  await window.posApi.resetTestOrdersForLaunchDay(pin);
                  await onOpenOrdersUpdated();
                  setOwnerActionModal(null);
                  onStatusMessage('Test orders cleared & invoice counters reset for launch day');
                },
              })
            }
            className="px-4 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
          >
            <RotateCcw className="w-4 h-4" /> Reset Test Orders for Launch Day
          </button>
        </section>
      </div>

      {/* Variant Manager Modal */}
      {variantTargetItem && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Manage Variants — ${variantTargetItem.name}`}
            className="w-full max-w-2xl rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">
                  Variants — {variantTargetItem.name}
                </h3>
                <p className="text-slate-400">
                  Add, edit, or link variants to AUTO_SALE inventory items.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close variant manager"
                onClick={() => setVariantTargetItemId(null)}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-48 overflow-auto rounded-xl border border-slate-800">
              <table className="w-full text-left">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Variant</th>
                    <th className="px-3 py-2 text-right">Dine-In</th>
                    <th className="px-3 py-2 text-right">Takeaway</th>
                    <th className="px-3 py-2 text-right">Swiggy</th>
                    <th className="px-3 py-2 text-right">Zomato</th>
                    <th className="px-3 py-2">Stock</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {variantTargetItem.variants.map((v) => {
                    const inv = v.stock_item_id ? inventoryById.get(v.stock_item_id) : undefined;
                    return (
                      <tr key={v.id}>
                        <td className="px-3 py-2 text-white font-medium">{v.name}</td>
                        <td className="px-3 py-2 text-right">
                          {formatCurrency(v.dine_in_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {formatCurrency(v.takeaway_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {formatCurrency(v.swiggy_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {formatCurrency(v.zomato_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-slate-400">{inv ? inv.name : '-'}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => startEditVariant(v)}
                            className="text-sky-300 hover:text-sky-200 font-semibold"
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {variantTargetItem.variants.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                        No variants yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-200">
                  {editingVariantId !== null ? 'Edit Variant' : 'Add Variant'}
                </span>
                {editingVariantId !== null && (
                  <button
                    type="button"
                    onClick={resetVariantForm}
                    className="text-slate-400 hover:text-white underline"
                  >
                    Cancel Variant Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div>
                  <label htmlFor="var-name" className="block text-[11px] text-slate-400 mb-1">
                    Variant Name
                  </label>
                  <input
                    id="var-name"
                    type="text"
                    value={variantName}
                    onChange={(e) => setVariantName(e.target.value)}
                    placeholder="e.g. Large"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label htmlFor="var-dinein" className="block text-[11px] text-slate-400 mb-1">
                    Dine-In ({currencySymbol})
                  </label>
                  <input
                    id="var-dinein"
                    type="number"
                    min="0"
                    step="0.01"
                    value={variantDineInRs}
                    onChange={(e) => setVariantDineInRs(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label htmlFor="var-takeaway" className="block text-[11px] text-slate-400 mb-1">
                    Takeaway ({currencySymbol})
                  </label>
                  <input
                    id="var-takeaway"
                    type="number"
                    min="0"
                    step="0.01"
                    value={variantTakeawayRs}
                    onChange={(e) => setVariantTakeawayRs(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label htmlFor="var-swiggy" className="block text-[11px] text-slate-400 mb-1">
                    Swiggy ({currencySymbol})
                  </label>
                  <input
                    id="var-swiggy"
                    type="number"
                    min="0"
                    step="0.01"
                    value={variantSwiggyRs}
                    onChange={(e) => setVariantSwiggyRs(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label htmlFor="var-zomato" className="block text-[11px] text-slate-400 mb-1">
                    Zomato ({currencySymbol})
                  </label>
                  <input
                    id="var-zomato"
                    type="number"
                    min="0"
                    step="0.01"
                    value={variantZomatoRs}
                    onChange={(e) => setVariantZomatoRs(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                </div>
                <div>
                  <label htmlFor="var-stock" className="block text-[11px] text-slate-400 mb-1">
                    Linked Stock Item
                  </label>
                  <select
                    id="var-stock"
                    value={variantStockItemId}
                    onChange={(e) => setVariantStockItemId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                  >
                    <option value="">None</option>
                    {inventoryItems.map((inv) => (
                      <option key={inv.id} value={String(inv.id)}>
                        {inv.name} ({inv.tracking_mode})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editingVariantId !== null && (
                <label className="inline-flex items-center gap-1.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={variantIsActive}
                    onChange={(e) => setVariantIsActive(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Variant Active
                </label>
              )}

              {variantError && (
                <div
                  role="alert"
                  className="rounded-lg bg-rose-500/15 border border-rose-500/30 px-3 py-2 text-xs text-rose-300"
                >
                  {variantError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setVariantTargetItemId(null)}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-700 text-slate-300"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleSaveVariantClick}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 font-bold text-slate-950"
                >
                  {editingVariantId !== null ? 'Update Variant' : 'Save Variant'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {ownerActionModal && (
        <OwnerPinModal
          title={ownerActionModal.title}
          description={ownerActionModal.description}
          confirmLabel={ownerActionModal.confirmLabel}
          onCancel={() => setOwnerActionModal(null)}
          onConfirm={(pin) => ownerActionModal.onConfirm(pin)}
        />
      )}
    </div>
  );
}
