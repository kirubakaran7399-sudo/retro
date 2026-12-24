import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crop,
  DatabaseBackup,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Pencil,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  formatCurrency,
  parseRupeesToPaise,
  SPECIAL_99_OFFER_CATEGORY_NAME,
  type Addon,
  type InventoryItem,
  type MenuImportPayload,
  type MenuItemVariant,
  type RestaurantSettings,
  type Special99OfferStatus,
  type StaffUser,
} from '@retro/shared';
import type {
  AppUpdateStatusDto,
  BackupStatusDto,
  CatalogData,
  MenuItemWithDetails,
  PrinterStatusDto,
  PrintJobOutcome,
} from '../../shared/posApi';
import { OwnerPinModal } from './OwnerPinModal';
import { ImageCropModal } from './ImageCropModal';
import {
  humanizePosError,
  parseStrict4DigitPinPaste,
  useDialogFocusTrap,
} from '../utils/posUi';

export interface SettingsAndMenuViewProps {
  ownerPin: string;
  settings: RestaurantSettings;
  catalog: CatalogData;
  currencySymbol?: string;
  requestedTab?: { tab: SettingsTab; nonce: number } | null;
  onSettingsUpdated: (updated: RestaurantSettings) => void;
  onCatalogUpdated: () => Promise<void>;
  onOpenOrdersUpdated?: () => Promise<void>;
  onOwnerPinUpdated?: (nextPin: string) => void;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onBackupCompleted?: (savedPath: string) => void;
  onStatusMessage: (msg: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export type SettingsTab = 'cafe' | 'menu' | 'printer' | 'backups' | 'staff';

const MENU_PAGE_SIZE = 50;
const PIN_RE = /^\d{4}$/;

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
    printer_width_mm: String(settings.printer_width_mm),
    gst_enabled: String(settings.gst_enabled),
    currency_symbol: settings.currency_symbol || 'Rs.',
    logo_path: settings.logo_path,
    receipt_footer: settings.receipt_footer ?? '',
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
  return parseRupeesToPaise(trimmed);
}

function formatCutoffHour(raw: string): string {
  const parsed = parsePositiveInteger(raw, 0, 23);
  if (parsed === null) return 'Invalid hour';
  const period = parsed >= 12 ? 'PM' : 'AM';
  const h12 = parsed % 12 === 0 ? 12 : parsed % 12;
  return `${String(h12).padStart(2, '0')}:00 ${period}`;
}

export function SettingsAndMenuView({
  ownerPin,
  settings,
  catalog,
  currencySymbol: currencySymbolProp,
  requestedTab,
  onSettingsUpdated,
  onCatalogUpdated,
  onOpenOrdersUpdated,
  onOwnerPinUpdated,
  onPrintResults,
  onBackupCompleted,
  onStatusMessage,
  onDirtyChange,
}: SettingsAndMenuViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(requestedTab?.tab ?? 'cafe');

  useEffect(() => {
    if (requestedTab) {
      setActiveTab(requestedTab.tab);
    }
  }, [requestedTab]);

  const [form, setForm] = useState<Record<keyof RestaurantSettings, string>>(() =>
    settingsToForm(settings),
  );
  const [ownerSettingsStatus, setOwnerSettingsStatus] = useState<'loading' | 'loaded' | 'error'>(
    () => (typeof window.posApi.getOwnerSettings === 'function' ? 'loading' : 'loaded'),
  );
  const dirtyFieldsRef = useRef<Set<keyof RestaurantSettings>>(new Set());
  const [hasUnsavedSettings, setHasUnsavedSettings] = useState(false);
  const variantDialogRef = useRef<HTMLDivElement | null>(null);
  const relaySecretSavedRef = useRef(false);
  const [showRelaySecret, setShowRelaySecret] = useState(false);

  const [staffList, setStaffList] = useState<StaffUser[]>([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [cashierTargetId, setCashierTargetId] = useState<number>(0);
  const [cashierNewPin, setCashierNewPin] = useState('');
  const [cashierConfirmPin, setCashierConfirmPin] = useState('');
  const [ownerNewPin, setOwnerNewPin] = useState('');
  const [ownerConfirmPin, setOwnerConfirmPin] = useState('');

  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);

  // Printer status & test print
  const [printerStatus, setPrinterStatus] = useState<PrinterStatusDto | null>(null);
  const [checkingPrinter, setCheckingPrinter] = useState(false);
  const printerStatusReqRef = useRef(0);
  const [testingPrint, setTestingPrint] = useState(false);
  const testPrintLockRef = useRef(false);

  // Backup status & action
  const [backupStatus, setBackupStatus] = useState<BackupStatusDto | null>(null);
  const [checkingBackup, setCheckingBackup] = useState(false);
  const backupStatusReqRef = useRef(0);
  const [backingUp, setBackingUp] = useState(false);
  const backupLockRef = useRef(false);

  // App auto-update status (Owner-only)
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatusDto | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  // Category & Menu Item Quick Add/Edit state
  const [newCategoryName, setNewCategoryName] = useState('');
  const [editingMenuItemId, setEditingMenuItemId] = useState<number | null>(null);
  const [editingMenuItemIsAvailable, setEditingMenuItemIsAvailable] = useState(true);
  const [menuItemCatId, setMenuItemCatId] = useState<number>(
    catalog.categories[0]?.id ?? 0,
  );
  const [menuItemName, setMenuItemName] = useState('');
  const [menuItemShortCode, setMenuItemShortCode] = useState('');
  const [menuItemIsVeg, setMenuItemIsVeg] = useState(true);
  const [menuItemDineInRs, setMenuItemDineInRs] = useState('100');
  const [menuItemTakeawayRs, setMenuItemTakeawayRs] = useState('110');
  const [menuItemSwiggyRs, setMenuItemSwiggyRs] = useState('120');
  const [menuItemZomatoRs, setMenuItemZomatoRs] = useState('120');
  const [menuItemStockItemId, setMenuItemStockItemId] = useState<string>('');
  const [menuItemAddonIds, setMenuItemAddonIds] = useState<number[]>([]);

  // Menu search, category filter, pagination & photos
  const [menuSearch, setMenuSearch] = useState('');
  const [menuCategoryFilter, setMenuCategoryFilter] = useState<string>('ALL');
  const [menuPage, setMenuPage] = useState(0);
  const [showAllMenuItems, setShowAllMenuItems] = useState(false);
  const [photoUrlsByPath, setPhotoUrlsByPath] = useState<Record<string, string>>({});
  const [photoBusyItemId, setPhotoBusyItemId] = useState<number | null>(null);
  const photoLockRef = useRef(false);
  const [pendingCrop, setPendingCrop] = useState<{
    item: MenuItemWithDetails;
    imageSrc: string | null;
    originalPath?: string;
    outputMime: 'image/png' | 'image/jpeg';
  } | null>(null);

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

  // Sync non-dirty public settings without ever overwriting relay_secret or user edits
  useEffect(() => {
    setForm((prev) => {
      const next = settingsToForm(settings);
      const merged = { ...prev };
      for (const key of Object.keys(next) as Array<keyof RestaurantSettings>) {
        if (key === 'relay_secret') continue;
        if (!dirtyFieldsRef.current.has(key)) {
          merged[key] = next[key];
        }
      }
      return merged;
    });
  }, [settings]);

  // Load unmasked owner settings (including relay_secret) safely without clobbering typed edits
  useEffect(() => {
    onDirtyChange?.(hasUnsavedSettings);
  }, [hasUnsavedSettings, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    if (typeof window.posApi.getOwnerSettings !== 'function') {
      setOwnerSettingsStatus('loaded');
      return;
    }
    let cancelled = false;
    setOwnerSettingsStatus('loading');
    void window.posApi
      .getOwnerSettings(ownerPin)
      .then((full) => {
        if (cancelled) return;
        setForm((prev) => {
          const next = settingsToForm(full);
          const merged = { ...prev };
          for (const key of Object.keys(next) as Array<keyof RestaurantSettings>) {
            if (key === 'relay_secret' && relaySecretSavedRef.current) continue;
            if (!dirtyFieldsRef.current.has(key)) {
              merged[key] = next[key];
            }
          }
          return merged;
        });
        setOwnerSettingsStatus('loaded');
      })
      .catch((err) => {
        if (cancelled) return;
        setOwnerSettingsStatus('error');
        setErrorBanner(humanizePosError(err, 'Failed to load owner settings'));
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
    setStaffLoading(true);
    void window.posApi
      .listStaff(ownerPin)
      .then((list) => {
        if (cancelled) return;
        setStaffList(list);
        const cashiers = list.filter((s) => s.role === 'CASHIER');
        if (cashiers.length > 0) {
          setCashierTargetId((prev) =>
            cashiers.some((c) => c.id === prev) ? prev : cashiers[0].id,
          );
        } else {
          setCashierTargetId(0);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(humanizePosError(err, 'Failed to load staff users'));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setStaffLoading(false);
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
          setErrorBanner(humanizePosError(err, 'Failed to load inventory items'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ownerPin]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally reset menu pagination when filters change
  useEffect(() => {
    setMenuPage(0);
  }, [menuSearch, menuCategoryFilter]);

  useEffect(() => {
    if (
      menuCategoryFilter !== 'ALL' &&
      !catalog.categories.some((c) => String(c.id) === menuCategoryFilter)
    ) {
      setMenuCategoryFilter('ALL');
    }
  }, [catalog.categories, menuCategoryFilter]);

  useDialogFocusTrap(
    variantDialogRef,
    variantTargetItemId !== null && ownerActionModal === null,
  );

  // Esc closes Variant Manager modal when OwnerPinModal is not open on top
  useEffect(() => {
    if (variantTargetItemId === null || ownerActionModal !== null) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setVariantTargetItemId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [variantTargetItemId, ownerActionModal]);

  const printerNameRef = useRef(form.printer_name);
  printerNameRef.current = form.printer_name;
  const backupDirRef = useRef(form.backup_dir);
  backupDirRef.current = form.backup_dir;
  const skipNextBackupDebounceRef = useRef(false);

  const refreshPrinterStatus = useCallback(async (printerNameOverride?: string) => {
    if (typeof window.posApi.getPrinterStatus !== 'function') return;
    const reqId = ++printerStatusReqRef.current;
    setCheckingPrinter(true);
    try {
      const status = await window.posApi.getPrinterStatus(
        printerNameOverride ?? printerNameRef.current,
      );
      if (reqId !== printerStatusReqRef.current) return;
      setPrinterStatus(status);
    } catch (err) {
      if (reqId !== printerStatusReqRef.current) return;
      setErrorBanner(humanizePosError(err, 'Failed to query printer status'));
    } finally {
      if (reqId === printerStatusReqRef.current) {
        setCheckingPrinter(false);
      }
    }
  }, []);

  const refreshBackupStatus = useCallback(
    async (dirOverride?: string) => {
      if (typeof window.posApi.getBackupStatus !== 'function') return;
      const reqId = ++backupStatusReqRef.current;
      setCheckingBackup(true);
      try {
        const status = await window.posApi.getBackupStatus(
          ownerPin,
          dirOverride ?? backupDirRef.current,
        );
        if (reqId !== backupStatusReqRef.current) return;
        setBackupStatus(status);
      } catch (err) {
        if (reqId !== backupStatusReqRef.current) return;
        setErrorBanner(humanizePosError(err, 'Failed to load backup status'));
      } finally {
        if (reqId === backupStatusReqRef.current) {
          setCheckingBackup(false);
        }
      }
    },
    [ownerPin],
  );

  // Query Windows Spooler immediately when tab opens; debounce 500ms while typing printer name
  const wasPrinterTabRef = useRef(false);
  const [offerStatus, setOfferStatus] = useState<Special99OfferStatus | null>(null);
  const [offerToggleBusy, setOfferToggleBusy] = useState(false);

  const refreshOfferStatus = useCallback(async () => {
    if (typeof window.posApi.getSpecial99OfferStatus !== 'function') return;
    try {
      const status = await window.posApi.getSpecial99OfferStatus();
      setOfferStatus(status);
    } catch {
      // Keep non-blocking if unavailable in legacy mocks
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'menu') return;
    void refreshOfferStatus();
  }, [activeTab, refreshOfferStatus]);

  async function handleToggleSpecial99Offer() {
    if (offerToggleBusy || typeof window.posApi.setSpecial99OfferActive !== 'function') return;
    const nextActive = !(offerStatus?.active ?? false);
    const applyToggle = async (pin: string) => {
      setOfferToggleBusy(true);
      try {
        const updated = await window.posApi.setSpecial99OfferActive(nextActive, pin);
        setOfferStatus(updated);
        await onCatalogUpdated();
        onStatusMessage(
          updated.active
            ? `${SPECIAL_99_OFFER_CATEGORY_NAME} menu is now Active on POS Billing`
            : `${SPECIAL_99_OFFER_CATEGORY_NAME} menu is now Hidden from POS Billing`,
        );
      } catch (err) {
        setErrorBanner(humanizePosError(err, 'Failed to update offer menu visibility'));
        throw err;
      } finally {
        setOfferToggleBusy(false);
      }
    };

    if (ownerPin) {
      try {
        await applyToggle(ownerPin);
      } catch {
        // Error banner already shown
      }
      return;
    }

    setOwnerActionModal({
      title: nextActive ? `Activate ${SPECIAL_99_OFFER_CATEGORY_NAME}` : `Hide ${SPECIAL_99_OFFER_CATEGORY_NAME}`,
      description: nextActive
        ? 'Show all Special ₹99 Offer items on Dine-In and Takeaway billing.'
        : 'Hide Special ₹99 Offer items from POS billing without deleting items or past sales.',
      confirmLabel: nextActive ? 'Activate Menu' : 'Hide Menu',
      onConfirm: async (pin) => {
        await applyToggle(pin);
        setOwnerActionModal(null);
      },
    });
  }

  useEffect(() => {
    if (activeTab !== 'printer') {
      wasPrinterTabRef.current = false;
      return;
    }
    const isTabOpen = !wasPrinterTabRef.current;
    wasPrinterTabRef.current = true;
    if (isTabOpen) {
      void refreshPrinterStatus(form.printer_name);
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshPrinterStatus(form.printer_name);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeTab, form.printer_name, refreshPrinterStatus]);

  // Query backup status immediately when tab opens; debounce 500ms while typing backup dir
  const lastBackupsEntryRef = useRef<{ active: boolean; ownerPin: string }>({
    active: false,
    ownerPin,
  });
  useEffect(() => {
    if (activeTab !== 'backups') {
      lastBackupsEntryRef.current = { active: false, ownerPin };
      return;
    }
    const prev = lastBackupsEntryRef.current;
    const isImmediate = !prev.active || prev.ownerPin !== ownerPin;
    lastBackupsEntryRef.current = { active: true, ownerPin };
    if (isImmediate) {
      skipNextBackupDebounceRef.current = false;
      void refreshBackupStatus(form.backup_dir);
      return;
    }
    if (skipNextBackupDebounceRef.current) {
      skipNextBackupDebounceRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshBackupStatus(form.backup_dir);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeTab, ownerPin, form.backup_dir, refreshBackupStatus]);

  const refreshUpdateStatus = useCallback(async () => {
    if (typeof window.posApi.getUpdateStatus !== 'function') return;
    try {
      setUpdateStatus(await window.posApi.getUpdateStatus(ownerPin));
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to load update status'));
    }
  }, [ownerPin]);

  // Load update status on Backups tab; poll only while a check/download is in progress
  useEffect(() => {
    if (activeTab !== 'backups') return;
    void refreshUpdateStatus();
  }, [activeTab, refreshUpdateStatus]);

  const updateInProgress =
    updateStatus?.state === 'checking' ||
    updateStatus?.state === 'available' ||
    updateStatus?.state === 'downloading';

  useEffect(() => {
    if (activeTab !== 'backups' || !updateInProgress) return;
    const timer = setInterval(() => {
      void refreshUpdateStatus();
    }, 3000);
    return () => clearInterval(timer);
  }, [activeTab, updateInProgress, refreshUpdateStatus]);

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

  // Load photo data URLs for displayed menu items that have a photo_path
  useEffect(() => {
    if (activeTab !== 'menu') return;
    if (typeof window.posApi.getMenuPhotoDataUrl !== 'function') return;
    const missingPaths = Array.from(
      new Set(
        displayedMenuItems
          .map((item) => item.photo_path)
          .filter((p): p is string => Boolean(p) && !(p! in photoUrlsByPath)),
      ),
    );
    if (missingPaths.length === 0) return;

    let cancelled = false;
    void Promise.all(
      missingPaths.map(async (photoPath) => {
        try {
          const dataUrl = await window.posApi.getMenuPhotoDataUrl(photoPath);
          return [photoPath, dataUrl] as const;
        } catch {
          return [photoPath, null] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setPhotoUrlsByPath((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const [photoPath, url] of entries) {
          if (url && !next[photoPath]) {
            next[photoPath] = url;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab, displayedMenuItems, photoUrlsByPath]);

  const variantTargetItem = useMemo(
    () => catalog.items.find((i) => i.id === variantTargetItemId) ?? null,
    [catalog.items, variantTargetItemId],
  );

  const cashierUsers = useMemo(
    () => staffList.filter((s) => s.role === 'CASHIER'),
    [staffList],
  );
  const ownerUser = useMemo(
    () => staffList.find((s) => s.role === 'OWNER') ?? null,
    [staffList],
  );

  const currencySymbol = currencySymbolProp || form.currency_symbol || '₹';

  function updateField(key: keyof RestaurantSettings, value: string) {
    dirtyFieldsRef.current.add(key);
    if (!hasUnsavedSettings) {
      setHasUnsavedSettings(true);
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function validateSettingsForm(): { message: string; tab: SettingsTab; fieldId: string } | null {
    if (!form.restaurant_name.trim()) {
      return { message: 'Restaurant name is required.', tab: 'cafe', fieldId: 'set-restaurant-name' };
    }
    const gstin = form.gstin.trim();
    if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(gstin)) {
      return {
        message: 'GSTIN must be a valid 15-character Indian GSTIN (e.g., 27ABCDE1234F1Z5).',
        tab: 'cafe',
        fieldId: 'set-gstin',
      };
    }
    const fssai = form.fssai_license.trim();
    if (fssai && !/^\d{14}$/.test(fssai)) {
      return {
        message: 'FSSAI license must be a 14-digit number.',
        tab: 'cafe',
        fieldId: 'set-fssai',
      };
    }
    const sac = form.sac_code.trim();
    if (sac && !/^\d{4,8}$/.test(sac)) {
      return {
        message: 'SAC code must be 4 to 8 digits (e.g., 996331).',
        tab: 'cafe',
        fieldId: 'set-sac-code',
      };
    }
    const prefixFields: Array<{
      key: 'invoice_prefix' | 'credit_note_prefix' | 'aggregator_prefix';
      label: string;
      fieldId: string;
    }> = [
      { key: 'invoice_prefix', label: 'Invoice prefix', fieldId: 'set-invoice-prefix' },
      { key: 'credit_note_prefix', label: 'Credit Note prefix', fieldId: 'set-cn-prefix' },
      { key: 'aggregator_prefix', label: 'Aggregator prefix', fieldId: 'set-agg-prefix' },
    ];
    for (const { key, label, fieldId } of prefixFields) {
      const trimmed = form[key].trim();
      if (!trimmed || /[/\s]/.test(trimmed)) {
        return {
          message: `${label} is required and cannot contain "/" or spaces.`,
          tab: 'cafe',
          fieldId,
        };
      }
    }
    if (!form.printer_name.trim()) {
      return { message: 'Windows printer name is required.', tab: 'printer', fieldId: 'set-printer-name' };
    }
    if (parsePositiveInteger(form.business_day_cutoff_hour, 0, 23) === null) {
      return {
        message: 'Business day cutoff hour must be an integer between 0 and 23.',
        tab: 'cafe',
        fieldId: 'set-cutoff-hour',
      };
    }
    if (parsePositiveInteger(form.backup_retention_days, 1) === null) {
      return {
        message: 'Backup retention days must be an integer of at least 1.',
        tab: 'backups',
        fieldId: 'set-backup-retention',
      };
    }
    return null;
  }

  function resetMenuItemForm() {
    setEditingMenuItemId(null);
    setEditingMenuItemIsAvailable(true);
    setMenuItemCatId(catalog.categories[0]?.id ?? 0);
    setMenuItemName('');
    setMenuItemShortCode('');
    setMenuItemIsVeg(true);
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
    setEditingMenuItemIsAvailable(item.is_available);
    setMenuItemCatId(item.category_id);
    setMenuItemName(item.name);
    setMenuItemShortCode(item.short_code ?? '');
    setMenuItemIsVeg(item.is_veg !== false);
    setMenuItemDineInRs(String(item.dine_in_price_paise / 100));
    setMenuItemTakeawayRs(String(item.takeaway_price_paise / 100));
    setMenuItemSwiggyRs(String(item.swiggy_price_paise / 100));
    setMenuItemZomatoRs(String(item.zomato_price_paise / 100));
    setMenuItemStockItemId(item.stock_item_id ? String(item.stock_item_id) : '');
    setMenuItemAddonIds(item.addonIds ?? []);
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
      setErrorBanner(humanizePosError(err, 'Failed to select logo file'));
    }
  }

  async function handleBrowseBackupDir() {
    setErrorBanner(null);
    try {
      const dir = await window.posApi.selectFolder(form.backup_dir || undefined);
      if (dir) {
        if (activeTab === 'backups' && dir !== form.backup_dir) {
          skipNextBackupDebounceRef.current = true;
        }
        updateField('backup_dir', dir);
        if (activeTab === 'backups') {
          void refreshBackupStatus(dir);
        }
      }
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to select backup folder'));
    }
  }

  async function handleCheckForUpdates() {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setErrorBanner(null);
    try {
      setUpdateStatus(await window.posApi.checkForUpdates(ownerPin));
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to check for updates'));
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleInstallUpdate() {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setErrorBanner(null);
    try {
      const res = await window.posApi.installUpdate(ownerPin);
      if (!res.ok) {
        setErrorBanner(res.error ?? 'Update could not be installed.');
        setInstallingUpdate(false);
      } else {
        onStatusMessage('Restarting to install update...');
      }
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to install update'));
      setInstallingUpdate(false);
    }
  }

  async function handleTestPrint() {
    if (testingPrint || testPrintLockRef.current) return;
    testPrintLockRef.current = true;
    setTestingPrint(true);
    setErrorBanner(null);
    try {
      const res = await window.posApi.testPrint({
        printerName: form.printer_name.trim() || undefined,
        currencySymbol: form.currency_symbol,
        logoPath: form.logo_path,
      });
      onPrintResults(res);
      const allOk = res.every((r) => r.ok);
      const unsavedSuffix = hasUnsavedSettings ? ' (previewing unsaved edits — click Save Settings to apply)' : '';
      onStatusMessage(
        allOk
          ? `Test Bill + KOT sent to printer${unsavedSuffix}`
          : 'Test print queued with printer error',
      );
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Test print failed'));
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
        form.backup_dir.trim(),
        retention,
      );
      onBackupCompleted?.(savedPath);
      onStatusMessage(`Backup created: ${savedPath}`);
      void refreshBackupStatus();
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Backup failed'));
    } finally {
      backupLockRef.current = false;
      setBackingUp(false);
    }
  }

  function handleSaveSettingsClick() {
    setErrorBanner(null);
    const validationError = validateSettingsForm();
    if (validationError) {
      setActiveTab(validationError.tab);
      setErrorBanner(validationError.message);
      requestAnimationFrame(() => document.getElementById(validationError.fieldId)?.focus());
      return;
    }

    if (ownerSettingsStatus === 'loading' && !dirtyFieldsRef.current.has('relay_secret')) {
      setErrorBanner(
        'Secure WhatsApp relay settings are still loading. Wait a moment and click Save Settings again.',
      );
      return;
    }

    const patch: Partial<Record<keyof RestaurantSettings, string>> = {
      ...form,
      gstin: form.gstin.trim().toUpperCase(),
      invoice_prefix: form.invoice_prefix.trim(),
      credit_note_prefix: form.credit_note_prefix.trim(),
      aggregator_prefix: form.aggregator_prefix.trim(),
    };
    if (ownerSettingsStatus !== 'loaded' && !dirtyFieldsRef.current.has('relay_secret')) {
      delete patch.relay_secret;
    }

    setOwnerActionModal({
      title: 'Save Restaurant Settings',
      description: 'Enter Owner PIN to save settings changes.',
      confirmLabel: 'Save Settings',
      onConfirm: async (pin) => {
        const updated = await window.posApi.updateSettings(patch, pin);
        const retainedSecret =
          patch.relay_secret !== undefined ? patch.relay_secret : form.relay_secret;
        dirtyFieldsRef.current.clear();
        setHasUnsavedSettings(false);
        setForm({ ...settingsToForm(updated), relay_secret: retainedSecret });
        if (patch.relay_secret !== undefined) {
          relaySecretSavedRef.current = true;
          setOwnerSettingsStatus('loaded');
        }
        onSettingsUpdated({ ...updated, relay_secret: '' });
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

    const editingItem =
      editingMenuItemId !== null
        ? catalog.items.find((item) => item.id === editingMenuItemId)
        : undefined;
    if (!editingItem?.has_variants && dineIn === 0 && takeaway === 0 && swiggy === 0 && zomato === 0) {
      setErrorBanner('Enter at least one positive price for non-variant items.');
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
          `Short code "${normalizedShortCode}" is already used by "${clash.name}". Choose a unique short code or clear it.`,
        );
        return;
      }
    }

    const stockItemId = menuItemStockItemId ? Number(menuItemStockItemId) : null;
    const isEditing = editingMenuItemId !== null;
    const preservedAvailable = isEditing ? editingMenuItemIsAvailable : true;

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
            isAvailable: preservedAvailable,
            isVeg: menuItemIsVeg,
            ownerPin: pin,
          });
        } catch (err) {
          throw new Error(humanizePosError(err, 'Failed to save menu item'));
        }
        await onCatalogUpdated();
        resetMenuItemForm();
        setOwnerActionModal(null);
        onStatusMessage(isEditing ? 'Menu item updated' : 'Menu item saved');
      },
    });
  }

  async function submitItemPhoto(
    item: MenuItemWithDetails,
    sourcePathOrDataUrl: string,
    statusText: string,
  ): Promise<void> {
    if (photoLockRef.current) return;
    setErrorBanner(null);
    photoLockRef.current = true;
    setPhotoBusyItemId(item.id);
    try {
      await window.posApi.uploadMenuPhoto(item.id, sourcePathOrDataUrl, ownerPin);
      await onCatalogUpdated();
      onStatusMessage(statusText);
    } finally {
      photoLockRef.current = false;
      setPhotoBusyItemId(null);
    }
  }

  async function handleUploadItemPhoto(item: MenuItemWithDetails) {
    if (photoLockRef.current) return;
    setErrorBanner(null);
    let picked: { path: string; contentText?: string; imageDataUrl?: string } | null = null;
    try {
      picked = await window.posApi.selectFile([
        { name: 'Food Photo', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
      ]);
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to open photo file'));
      return;
    }
    if (!picked) return;

    const lowerPath = picked.path.toLowerCase();
    const outputMime =
      lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
    setPendingCrop({
      item,
      imageSrc: picked.imageDataUrl ?? null,
      originalPath: picked.path,
      outputMime,
    });
  }

  async function handleRecropItemPhoto(item: MenuItemWithDetails) {
    if (photoLockRef.current || !item.photo_path) return;
    setErrorBanner(null);
    let imageSrc: string | null = photoUrlsByPath[item.photo_path] ?? null;
    if (!imageSrc && typeof window.posApi.getMenuPhotoDataUrl === 'function') {
      try {
        imageSrc = await window.posApi.getMenuPhotoDataUrl(item.photo_path);
      } catch (err) {
        setErrorBanner(humanizePosError(err, 'Failed to load photo for cropping'));
        return;
      }
    }
    if (!imageSrc) {
      setErrorBanner('Existing photo preview could not be loaded for cropping.');
      return;
    }
    const lowerPath = item.photo_path.toLowerCase();
    const outputMime =
      lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
    setPendingCrop({
      item,
      imageSrc,
      outputMime,
    });
  }

  async function handleRemoveItemPhoto(item: MenuItemWithDetails) {
    if (photoLockRef.current) return;
    setErrorBanner(null);
    photoLockRef.current = true;
    setPhotoBusyItemId(item.id);
    try {
      await window.posApi.removeMenuPhoto(item.id, ownerPin);
      await onCatalogUpdated();
      onStatusMessage(`Photo removed for "${item.name}"`);
    } catch (err) {
      setErrorBanner(humanizePosError(err, 'Failed to remove item photo'));
    } finally {
      photoLockRef.current = false;
      setPhotoBusyItemId(null);
    }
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
        await onCatalogUpdated();
        resetVariantForm();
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
        await onCatalogUpdated();
        resetAddonForm();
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
      setErrorBanner(humanizePosError(err, 'Failed to open menu file'));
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
          err instanceof Error
            ? `Invalid menu JSON: ${humanizePosError(err, 'Could not parse JSON')}`
            : 'Invalid menu JSON file',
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

        resetMenuItemForm();
        resetAddonForm();
        setVariantTargetItemId(null);
        await onCatalogUpdated();
        await refreshOfferStatus();
        setOwnerActionModal(null);
        onStatusMessage(
          `Imported ${stats.itemsCount} items (${stats.categoriesCount} categories, ${stats.variantsCount} variants)`,
        );
      },
    });
  }

  function handleUpdatePinSubmit(
    targetUser: StaffUser | null,
    pinValue: string,
    confirmPinValue: string,
    roleLabel: 'Cashier' | 'Owner',
    onCleared: () => void,
  ) {
    setErrorBanner(null);
    if (!targetUser) {
      setErrorBanner(`No active ${roleLabel} account found.`);
      return;
    }
    if (!PIN_RE.test(pinValue)) {
      setErrorBanner(`${roleLabel} PIN must be 4 digits.`);
      return;
    }
    if (pinValue !== confirmPinValue) {
      setErrorBanner(`${roleLabel} PIN and Confirm New PIN do not match.`);
      return;
    }

    setOwnerActionModal({
      title: `Update ${roleLabel} PIN`,
      description: `Authorize ${roleLabel} PIN update for "${targetUser.name}" with current Owner PIN.`,
      confirmLabel: `Update ${roleLabel} PIN`,
      onConfirm: async (pin) => {
        await window.posApi.updateStaffPin(targetUser.id, pinValue, pin);
        if (targetUser.role === 'OWNER') {
          onOwnerPinUpdated?.(pinValue);
        }
        onCleared();
        setOwnerActionModal(null);
        onStatusMessage(`${roleLabel} PIN updated`);
      },
    });
  }

  const cashierTarget =
    cashierUsers.find((u) => u.id === cashierTargetId) ?? cashierUsers[0] ?? null;

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: 'cafe', label: 'Café & GST' },
    { id: 'menu', label: 'Menu Import & Photos' },
    { id: 'printer', label: 'ATPOS Printer & Status' },
    { id: 'backups', label: 'Backups' },
    { id: 'staff', label: 'Staff PINs' },
  ];

  const inputCls =
    'w-full rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-3 py-2 text-xs text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#FBF6EE] text-[#2B1E16] overflow-y-auto p-5 gap-4">
      {/* Header & 5-Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#2B1E16]">Settings &amp; Menu</h2>
          <p className="text-xs text-[#6E5A4B]">
            Configure café GST details, menu catalog &amp; photos, ATPOS HL-300 printer, backups, and staff PINs.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSaveSettingsClick}
          className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5 shadow-[0_2px_8px_rgba(43,30,22,0.08)]"
        >
          <Save className="w-4 h-4" /> Save Settings
        </button>
      </div>

      {hasUnsavedSettings && (
        <div
          role="status"
          className="rounded-lg border border-[#D98A1F]/45 bg-[#D98A1F]/12 px-4 py-2.5 text-xs text-[#2B1E16] flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <span className="font-semibold">
            Unsaved changes — Test Print previews your edits, but live billing uses saved settings until you click Save Settings.
          </span>
          <button
            type="button"
            onClick={handleSaveSettingsClick}
            className="px-3 py-1.5 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] text-[11px] font-bold text-[#FFFFFF]"
          >
            Save Now
          </button>
        </div>
      )}

      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap gap-1.5 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-1 shadow-[0_2px_8px_rgba(43,30,22,0.06)] shrink-0"
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#D98A1F] text-[#FFFFFF]'
                  : 'text-[#6E5A4B] hover:bg-[#F3EADA] hover:text-[#2B1E16]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Sticky Error Banner */}
      {errorBanner && (
        <div
          role="alert"
          className="sticky top-0 z-20 rounded-lg border border-[#C62828]/40 bg-[#FFFFFF] shadow-[0_2px_8px_rgba(43,30,22,0.12)] px-4 py-2.5 text-xs text-[#C62828] flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setErrorBanner(null)}
            className="text-[#C62828] hover:text-[#2B1E16] p-0.5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: Café & GST */}
      {activeTab === 'cafe' && (
        <div className="space-y-4">
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#2B1E16]">Café Identity &amp; GST Invoicing</h3>
                <p className="text-xs text-[#6E5A4B]">
                  Printed on 80mm thermal receipts, Credit Notes, and WhatsApp PDF bills.
                </p>
              </div>
              <span className="rounded-full border border-[#E3D7C5] bg-[#F3EADA] px-3 py-1 text-[11px] font-medium text-[#6E5A4B] tabular-nums">
                Operational Cutoff: {formatCutoffHour(form.business_day_cutoff_hour)}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="set-restaurant-name" className="block font-medium text-[#6E5A4B] mb-1">
                  Restaurant Name
                </label>
                <input
                  id="set-restaurant-name"
                  type="text"
                  value={form.restaurant_name}
                  onChange={(e) => updateField('restaurant_name', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="set-phone" className="block font-medium text-[#6E5A4B] mb-1">
                  Phone
                </label>
                <input
                  id="set-phone"
                  type="text"
                  value={form.phone}
                  onChange={(e) => updateField('phone', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="set-address" className="block font-medium text-[#6E5A4B] mb-1">
                  Address
                </label>
                <input
                  id="set-address"
                  type="text"
                  value={form.address}
                  onChange={(e) => updateField('address', e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <span className="block font-medium text-[#6E5A4B] mb-1">
                  GST Billing (5% Inclusive)
                </span>
                <div className="flex gap-2">
                  {(
                    [
                      { value: 'true', label: 'GST On' },
                      { value: 'false', label: 'GST Off' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      id={opt.value === 'true' ? 'set-gst-enabled' : 'set-gst-disabled'}
                      type="button"
                      onClick={() => updateField('gst_enabled', opt.value)}
                      className={`flex-1 py-2 rounded-lg border font-bold text-xs transition-colors ${
                        form.gst_enabled === opt.value
                          ? 'border-[#D98A1F] bg-[#D98A1F]/15 text-[#2B1E16]'
                          : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#6E5A4B] hover:bg-[#F3EADA]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="set-gstin" className="block font-medium text-[#6E5A4B] mb-1">
                  GSTIN
                </label>
                <input
                  id="set-gstin"
                  type="text"
                  value={form.gstin}
                  onChange={(e) => updateField('gstin', e.target.value)}
                  className={`${inputCls} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="set-fssai" className="block font-medium text-[#6E5A4B] mb-1">
                  FSSAI License
                </label>
                <input
                  id="set-fssai"
                  type="text"
                  value={form.fssai_license}
                  onChange={(e) => updateField('fssai_license', e.target.value)}
                  className={`${inputCls} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="set-sac-code" className="block font-medium text-[#6E5A4B] mb-1">
                  SAC Code
                </label>
                <input
                  id="set-sac-code"
                  type="text"
                  value={form.sac_code}
                  onChange={(e) => updateField('sac_code', e.target.value)}
                  className={`${inputCls} font-mono tabular-nums`}
                />
              </div>

              <div>
                <label htmlFor="set-pos" className="block font-medium text-[#6E5A4B] mb-1">
                  Place of Supply
                </label>
                <input
                  id="set-pos"
                  type="text"
                  value={form.place_of_supply}
                  onChange={(e) => updateField('place_of_supply', e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="set-invoice-prefix" className="block font-medium text-[#6E5A4B] mb-1">
                  Invoice Prefix
                </label>
                <input
                  id="set-invoice-prefix"
                  type="text"
                  value={form.invoice_prefix}
                  onChange={(e) => updateField('invoice_prefix', e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="set-cn-prefix" className="block font-medium text-[#6E5A4B] mb-1">
                  Credit Note Prefix
                </label>
                <input
                  id="set-cn-prefix"
                  type="text"
                  value={form.credit_note_prefix}
                  onChange={(e) => updateField('credit_note_prefix', e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>

              <div>
                <label htmlFor="set-agg-prefix" className="block font-medium text-[#6E5A4B] mb-1">
                  Aggregator Prefix
                </label>
                <input
                  id="set-agg-prefix"
                  type="text"
                  value={form.aggregator_prefix}
                  onChange={(e) => updateField('aggregator_prefix', e.target.value)}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="set-cutoff-hour" className="block font-medium text-[#6E5A4B] mb-1">
                  Business Day Cutoff Hour (0–23)
                </label>
                <input
                  id="set-cutoff-hour"
                  type="text"
                  inputMode="numeric"
                  value={form.business_day_cutoff_hour}
                  onChange={(e) => updateField('business_day_cutoff_hour', e.target.value)}
                  className={`${inputCls} tabular-nums`}
                />
                <p className="mt-1 text-[11px] text-[#6E5A4B]">
                  Orders before {formatCutoffHour(form.business_day_cutoff_hour)} count toward the
                  previous business day.
                </p>
              </div>
              <div className="md:col-span-3">
                <label htmlFor="set-receipt-footer" className="block font-medium text-[#6E5A4B] mb-1">
                  Receipt Footer (Optional — up to 2 lines: Instagram, Google Review, or Wi-Fi)
                </label>
                <textarea
                  id="set-receipt-footer"
                  rows={2}
                  maxLength={300}
                  value={form.receipt_footer}
                  onChange={(e) => updateField('receipt_footer', e.target.value)}
                  placeholder={'Follow us @theretrocafeteria\nFree Wi-Fi: RetroCafe / coffee'}
                  className={inputCls}
                />
                <p className="mt-1 text-[11px] text-[#6E5A4B]">
                  Printed below &quot;Thank you! Visit again.&quot; on thermal bills and WhatsApp PDF receipts. Leave blank to hide.
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#2B1E16]">
                  WhatsApp Cloud Relay (Phase 2)
                </h3>
                <p className="text-xs text-[#6E5A4B]">
                  Automated PDF receipt delivery endpoint and shared secret.
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  ownerSettingsStatus === 'loaded'
                    ? form.relay_secret.trim()
                      ? 'bg-[#2E7D4F]/10 text-[#2E7D4F]'
                      : 'bg-[#F3EADA] text-[#6E5A4B]'
                    : ownerSettingsStatus === 'loading'
                      ? 'bg-[#D98A1F]/15 text-[#2B1E16]'
                      : 'bg-[#C62828]/10 text-[#C62828]'
                }`}
              >
                {ownerSettingsStatus === 'loaded'
                  ? form.relay_secret.trim()
                    ? 'Relay Secret Loaded'
                    : 'No Secret Configured'
                  : ownerSettingsStatus === 'loading'
                    ? 'Loading Relay Secret...'
                    : 'Secret Preserved (Reload Required)'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="set-relay-url" className="block font-medium text-[#6E5A4B] mb-1">
                  WhatsApp Relay URL
                </label>
                <input
                  id="set-relay-url"
                  type="text"
                  value={form.relay_url}
                  onChange={(e) => updateField('relay_url', e.target.value)}
                  placeholder="https://relay.example.com"
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="set-relay-secret" className="block font-medium text-[#6E5A4B] mb-1">
                  WhatsApp Relay Secret
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="set-relay-secret"
                    type={showRelaySecret ? 'text' : 'password'}
                    value={form.relay_secret}
                    onChange={(e) => updateField('relay_secret', e.target.value)}
                    placeholder={
                      ownerSettingsStatus === 'loading' ? 'Loading secret...' : 'Enter relay secret'
                    }
                    className={`${inputCls} flex-1 min-w-0`}
                  />
                  <button
                    type="button"
                    aria-label={showRelaySecret ? 'Hide relay secret' : 'Show relay secret'}
                    onClick={() => setShowRelaySecret((prev) => !prev)}
                    className="px-3 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16]"
                  >
                    {showRelaySecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label
                  htmlFor="set-whatsapp-template"
                  className="block font-medium text-[#6E5A4B] mb-1"
                >
                  WhatsApp Template Name
                </label>
                <input
                  id="set-whatsapp-template"
                  type="text"
                  value={form.whatsapp_template_name}
                  onChange={(e) => updateField('whatsapp_template_name', e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: Menu Import & Photos */}
      {activeTab === 'menu' && (
        <div className="space-y-4">
          {/* Menu Management & Importer */}
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#2B1E16]">Menu Management &amp; Importer</h3>
                <p className="text-xs text-[#6E5A4B] tabular-nums">
                  {catalog.categories.length} active categories • {catalog.items.length} active items •{' '}
                  {catalog.addons.length} add-ons loaded.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleImportMenuFile()}
                className="px-3.5 py-2 rounded-lg bg-[#D98A1F] hover:bg-[#C27816] text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
              >
                <Upload className="w-4 h-4" /> Import Menu JSON / CSV
              </button>
            </div>

            {/* One-Click Special ₹99 Offer Menu Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-4 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex items-center rounded bg-[#B83B2A] px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase text-[#FFFFFF] shrink-0">
                  ₹99 OFFER
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#2B1E16]">
                    Special ₹99 Offer Menu:{' '}
                    <span className={offerStatus?.active ? 'text-[#2E7D4F]' : 'text-[#6E5A4B]'}>
                      {offerStatus?.active ? 'Active' : 'Hidden'}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#6E5A4B]">
                    {offerStatus ? `${offerStatus.itemCount} items` : 'Loading items…'} at ₹99 • Dine-In &amp; Takeaway only • Keeps order history safe when hidden
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(offerStatus?.active)}
                aria-label="Special ₹99 Offer Menu"
                disabled={offerToggleBusy}
                onClick={() => void handleToggleSpecial99Offer()}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A1F] disabled:opacity-50 ${
                  offerStatus?.active
                    ? 'border-[#2E7D4F] bg-[#2E7D4F]'
                    : 'border-[#C9B8A3] bg-[#E3D7C5]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block h-4 w-4 transform rounded-full bg-[#FFFFFF] shadow transition-transform ${
                    offerStatus?.active ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
              {/* Quick Add Category */}
              <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-2.5">
                <h4 className="font-bold text-[#2B1E16]">Quick Add Category</h4>
                <div className="flex gap-2">
                  <input
                    type="text"
                    aria-label="New category name"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    placeholder="Category name"
                    className={`${inputCls} flex-1 min-w-0`}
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
                    className="px-3.5 py-2 rounded-lg bg-[#2B1E16] hover:bg-[#3F2D22] disabled:opacity-40 font-semibold text-[#FFFFFF]"
                  >
                    Add
                  </button>
                </div>
              </div>

              {/* Quick Add / Edit Menu Item */}
              <div className="lg:col-span-2 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-bold text-[#2B1E16]">
                    {editingMenuItemId !== null ? 'Edit Menu Item' : 'Quick Add Menu Item'}
                  </h4>
                  {editingMenuItemId !== null && (
                    <button
                      type="button"
                      onClick={resetMenuItemForm}
                      className="text-[#6E5A4B] hover:text-[#2B1E16] underline"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label htmlFor="menu-cat-select" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Category
                    </label>
                    <select
                      id="menu-cat-select"
                      value={menuItemCatId}
                      onChange={(e) => setMenuItemCatId(Number(e.target.value))}
                      className={inputCls}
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
                    <label htmlFor="menu-item-name" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Item Name
                    </label>
                    <input
                      id="menu-item-name"
                      type="text"
                      value={menuItemName}
                      onChange={(e) => setMenuItemName(e.target.value)}
                      placeholder="Item name"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label htmlFor="menu-item-code" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Short Code
                    </label>
                    <input
                      id="menu-item-code"
                      type="text"
                      value={menuItemShortCode}
                      onChange={(e) => setMenuItemShortCode(e.target.value)}
                      placeholder="e.g. CCF"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label htmlFor="menu-item-stock" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Linked Stock Item
                    </label>
                    <select
                      id="menu-item-stock"
                      value={menuItemStockItemId}
                      onChange={(e) => setMenuItemStockItemId(e.target.value)}
                      className={inputCls}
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
                    <label htmlFor="menu-dinein-price" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Dine-In ({currencySymbol})
                    </label>
                    <input
                      id="menu-dinein-price"
                      type="text"
                      inputMode="decimal"
                      value={menuItemDineInRs}
                      onChange={(e) => setMenuItemDineInRs(e.target.value)}
                      placeholder="Dine-In"
                      className={`${inputCls} tabular-nums`}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="menu-takeaway-price"
                      className="block text-[11px] font-medium text-[#6E5A4B] mb-1"
                    >
                      Takeaway ({currencySymbol})
                    </label>
                    <input
                      id="menu-takeaway-price"
                      type="text"
                      inputMode="decimal"
                      value={menuItemTakeawayRs}
                      onChange={(e) => setMenuItemTakeawayRs(e.target.value)}
                      placeholder="Optional"
                      className={`${inputCls} tabular-nums`}
                    />
                  </div>
                  <div>
                    <label htmlFor="menu-swiggy-price" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Swiggy ({currencySymbol})
                    </label>
                    <input
                      id="menu-swiggy-price"
                      type="text"
                      inputMode="decimal"
                      value={menuItemSwiggyRs}
                      onChange={(e) => setMenuItemSwiggyRs(e.target.value)}
                      placeholder="Optional"
                      className={`${inputCls} tabular-nums`}
                    />
                  </div>
                  <div>
                    <label htmlFor="menu-zomato-price" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                      Zomato ({currencySymbol})
                    </label>
                    <input
                      id="menu-zomato-price"
                      type="text"
                      inputMode="decimal"
                      value={menuItemZomatoRs}
                      onChange={(e) => setMenuItemZomatoRs(e.target.value)}
                      placeholder="Optional"
                      className={`${inputCls} tabular-nums`}
                    />
                  </div>
                </div>

                {/* Veg / Non-Veg Toggle */}
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-[11px] font-medium text-[#6E5A4B]">Dietary Tag:</span>
                  <div className="inline-flex rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-0.5">
                    <button
                      type="button"
                      onClick={() => setMenuItemIsVeg(true)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                        menuItemIsVeg
                          ? 'bg-[#2E7D4F]/15 text-[#2E7D4F]'
                          : 'text-[#6E5A4B]'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full bg-[#2E7D4F]" /> Veg
                    </button>
                    <button
                      type="button"
                      onClick={() => setMenuItemIsVeg(false)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                        !menuItemIsVeg
                          ? 'bg-[#C62828]/15 text-[#C62828]'
                          : 'text-[#6E5A4B]'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full bg-[#C62828]" /> Non-Veg
                    </button>
                  </div>
                </div>

                {catalog.addons.length > 0 && (
                  <div>
                    <div className="text-[11px] font-medium text-[#6E5A4B] mb-1.5">Allowed Add-ons</div>
                    <div className="flex flex-wrap gap-2">
                      {catalog.addons
                        .filter((addon) => addon.is_active || (menuItemAddonIds ?? []).includes(addon.id))
                        .map((addon) => {
                        const checked = (menuItemAddonIds ?? []).includes(addon.id);
                        return (
                          <label
                            key={addon.id}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 cursor-pointer ${
                              checked
                                ? 'border-[#D98A1F] bg-[#D98A1F]/15 text-[#2B1E16] font-semibold'
                                : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#6E5A4B]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMenuItemAddon(addon.id)}
                              className="accent-[#D98A1F]"
                            />
                            <span>
                              {addon.name} ({formatCurrency(addon.price_paise, currencySymbol)})
                              {addon.is_global ? ' • Global' : ''}
                              {!addon.is_active ? ' (Inactive)' : ''}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-3">
                  {!menuItemName.trim() && (
                    <span className="text-[11px] text-[#6E5A4B]">
                      Enter an item name to enable saving.
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!menuItemName.trim()}
                    onClick={handleSaveMenuItemClick}
                    className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-40 font-bold text-[#FFFFFF]"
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
                  <Search className="w-3.5 h-3.5 text-[#6E5A4B] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    aria-label="Search catalog items"
                    value={menuSearch}
                    onChange={(e) => setMenuSearch(e.target.value)}
                    placeholder="Search by item name or short code..."
                    className={`${inputCls} pl-8`}
                  />
                </div>
                <select
                  aria-label="Filter menu by category"
                  value={menuCategoryFilter}
                  onChange={(e) => setMenuCategoryFilter(e.target.value)}
                  className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-2 text-xs text-[#2B1E16] focus:border-[#D98A1F] focus:outline-none"
                >
                  <option value="ALL">All Categories ({catalog.items.length})</option>
                  {catalog.categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2 text-[#6E5A4B] tabular-nums">
                <span>
                  Showing {displayedMenuItems.length} of {filteredMenuItems.length}
                </span>
                {!showAllMenuItems && totalPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={safeMenuPage === 0}
                      onClick={() => setMenuPage((p) => Math.max(0, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-40 text-[#2B1E16]"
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
                      className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-40 text-[#2B1E16]"
                    >
                      Next
                    </button>
                  </>
                )}
                {filteredMenuItems.length > MENU_PAGE_SIZE && (
                  <button
                    type="button"
                    onClick={() => setShowAllMenuItems((prev) => !prev)}
                    className="px-2.5 py-1 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold"
                  >
                    {showAllMenuItems ? 'Paginate (50/page)' : `Show All (${filteredMenuItems.length})`}
                  </button>
                )}
              </div>
            </div>

            {/* Menu items table with Photos, Veg/Non-Veg & Separate Swiggy/Zomato Columns */}
            <div className="max-h-96 overflow-auto rounded-lg border border-[#E3D7C5]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[#F3EADA] text-[#6E5A4B] border-b border-[#E3D7C5] font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2">Photo</th>
                    <th scope="col" className="px-3 py-2">Code</th>
                    <th scope="col" className="px-3 py-2">Name</th>
                    <th scope="col" className="px-3 py-2 text-right">Dine-In</th>
                    <th scope="col" className="px-3 py-2 text-right">Takeaway</th>
                    <th scope="col" className="px-3 py-2 text-right">Swiggy</th>
                    <th scope="col" className="px-3 py-2 text-right">Zomato</th>
                    <th scope="col" className="px-3 py-2 text-right">Status</th>
                    <th scope="col" className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3D7C5]">
                  {displayedMenuItems.map((item) => {
                    const linkedStock = item.stock_item_id
                      ? inventoryById.get(item.stock_item_id)
                      : undefined;
                    const photoUrl = item.photo_path ? photoUrlsByPath[item.photo_path] : undefined;
                    const inactiveVariants = item.variants.filter((v) => !v.is_active).length;
                    const isPhotoBusy = photoBusyItemId === item.id;

                    return (
                      <tr key={item.id} className="hover:bg-[#F3EADA]/40">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <div className="w-9 h-9 rounded border border-[#E3D7C5] bg-[#FBF6EE] flex items-center justify-center overflow-hidden shrink-0">
                              {photoUrl ? (
                                <img
                                  src={photoUrl}
                                  alt={item.name}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <ImageIcon className="w-4 h-4 text-[#6E5A4B]/60" />
                              )}
                            </div>
                            <div className="flex flex-col gap-0.5">
                              <button
                                type="button"
                                disabled={isPhotoBusy}
                                onClick={() => void handleUploadItemPhoto(item)}
                                className="px-1.5 py-0.5 rounded border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[10px] font-semibold text-[#2B1E16] disabled:opacity-50"
                              >
                                {item.photo_path ? 'Replace' : 'Upload'}
                              </button>
                              {item.photo_path && (
                                <button
                                  type="button"
                                  disabled={isPhotoBusy}
                                  onClick={() => void handleRecropItemPhoto(item)}
                                  className="px-1.5 py-0.5 rounded border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[10px] font-semibold text-[#2B1E16] inline-flex items-center gap-0.5 disabled:opacity-50"
                                >
                                  <Crop className="w-2.5 h-2.5" /> Crop
                                </button>
                              )}
                              {item.photo_path && (
                                <button
                                  type="button"
                                  disabled={isPhotoBusy}
                                  onClick={() => void handleRemoveItemPhoto(item)}
                                  className="px-1.5 py-0.5 rounded border border-[#C62828]/30 bg-[#C62828]/10 hover:bg-[#C62828]/20 text-[10px] font-semibold text-[#C62828] inline-flex items-center gap-0.5 disabled:opacity-50"
                                >
                                  <Trash2 className="w-2.5 h-2.5" /> Remove
                                </button>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono text-[#6E5A4B] tabular-nums">
                          {item.short_code ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-[#2B1E16]">
                          <div className="font-semibold flex items-center gap-1.5">
                            <span
                              aria-label={item.is_veg === false ? 'Non-Veg' : 'Veg'}
                              className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                                item.is_veg === false ? 'bg-[#C62828]' : 'bg-[#2E7D4F]'
                              }`}
                            />
                            <span>{item.name}</span>
                          </div>
                          {(linkedStock || item.variants.length > 0) && (
                            <div className="text-[10px] text-[#6E5A4B] tabular-nums">
                              {linkedStock ? `Stock: ${linkedStock.name}` : ''}
                              {linkedStock && item.variants.length > 0 ? ' • ' : ''}
                              {item.variants.length > 0
                                ? `${item.variants.length} variants${
                                    inactiveVariants > 0 ? ` (${inactiveVariants} inactive)` : ''
                                  }`
                                : ''}
                            </div>
                          )}
                        </td>
                        {(() => {
                          const activeVars = item.has_variants
                            ? item.variants.filter((v) => v.is_active)
                            : [];
                          const renderPrice = (
                            basePaise: number,
                            variantKey:
                              | 'dine_in_price_paise'
                              | 'takeaway_price_paise'
                              | 'swiggy_price_paise'
                              | 'zomato_price_paise',
                          ) =>
                            activeVars.length > 0
                              ? `From ${formatCurrency(
                                  Math.min(...activeVars.map((v) => v[variantKey])),
                                  currencySymbol,
                                )}`
                              : formatCurrency(basePaise, currencySymbol);
                          return (
                            <>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {renderPrice(item.dine_in_price_paise, 'dine_in_price_paise')}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {renderPrice(item.takeaway_price_paise, 'takeaway_price_paise')}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {renderPrice(item.swiggy_price_paise, 'swiggy_price_paise')}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {renderPrice(item.zomato_price_paise, 'zomato_price_paise')}
                              </td>
                            </>
                          );
                        })()}
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setOwnerActionModal({
                                title: 'Toggle Item Availability',
                                description: `Mark "${item.name}" as ${
                                  item.is_available ? 'Sold Out' : 'In Stock'
                                }?`,
                                confirmLabel: 'Confirm',
                                onConfirm: async (pin) => {
                                  const nextAvail = !item.is_available;
                                  await window.posApi.toggleMenuItemAvailability(
                                    item.id,
                                    nextAvail,
                                    { ownerPin: pin },
                                  );
                                  await onCatalogUpdated();
                                  setOwnerActionModal(null);
                                  onStatusMessage(
                                    `"${item.name}" marked ${nextAvail ? 'In Stock' : 'Sold Out'}`,
                                  );
                                },
                              })
                            }
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                              item.is_available
                                ? 'bg-[#2E7D4F]/15 border-[#2E7D4F]/30 text-[#2E7D4F]'
                                : 'bg-[#C62828]/15 border-[#C62828]/30 text-[#C62828]'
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
                              className="px-2 py-1 rounded border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold inline-flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" /> Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => openVariantManager(item)}
                              className="px-2 py-1 rounded border border-[#D98A1F]/40 bg-[#D98A1F]/15 hover:bg-[#D98A1F]/25 text-[#2B1E16] font-semibold inline-flex items-center gap-1"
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
                      <td colSpan={9} className="px-3 py-8 text-center text-[#6E5A4B]">
                        {catalog.items.length === 0 ? (
                          'No menu items loaded yet.'
                        ) : (
                          <div className="flex flex-col items-center gap-2.5">
                            <span>No menu items match the current search/filter.</span>
                            {(menuSearch.trim() || menuCategoryFilter !== 'ALL') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMenuSearch('');
                                  setMenuCategoryFilter('ALL');
                                }}
                                className="px-3 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] text-xs font-semibold text-[#2B1E16]"
                              >
                                Clear filters
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Add-ons Management */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-bold text-[#2B1E16]">
                  {editingAddonId !== null ? 'Edit Add-on' : 'Add-ons Management'}
                </h4>
                {editingAddonId !== null && (
                  <button
                    type="button"
                    onClick={resetAddonForm}
                    className="text-[#6E5A4B] hover:text-[#2B1E16] underline"
                  >
                    Cancel Add-on Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
                <div>
                  <label htmlFor="addon-name-input" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Add-on Name
                  </label>
                  <input
                    id="addon-name-input"
                    type="text"
                    value={addonName}
                    onChange={(e) => setAddonName(e.target.value)}
                    placeholder="e.g. Extra Cheese"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="addon-price-input" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Price ({currencySymbol})
                  </label>
                  <input
                    id="addon-price-input"
                    type="text"
                    inputMode="decimal"
                    value={addonPriceRs}
                    onChange={(e) => setAddonPriceRs(e.target.value)}
                    className={`${inputCls} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="addon-stock-select" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Linked Stock Item
                  </label>
                  <select
                    id="addon-stock-select"
                    value={addonStockItemId}
                    onChange={(e) => setAddonStockItemId(e.target.value)}
                    className={inputCls}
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
                  <label className="inline-flex items-center gap-1.5 text-[#2B1E16]">
                    <input
                      type="checkbox"
                      checked={addonIsGlobal}
                      onChange={(e) => setAddonIsGlobal(e.target.checked)}
                      className="accent-[#D98A1F]"
                    />
                    Global add-on
                  </label>
                  {editingAddonId !== null && (
                    <label className="inline-flex items-center gap-1.5 text-[#2B1E16]">
                      <input
                        type="checkbox"
                        checked={addonIsActive}
                        onChange={(e) => setAddonIsActive(e.target.checked)}
                        className="accent-[#D98A1F]"
                      />
                      Active
                    </label>
                  )}
                </div>
                <div className="space-y-1">
                  <button
                    type="button"
                    disabled={!addonName.trim()}
                    onClick={handleSaveAddonClick}
                    className="w-full px-3 py-2 rounded-lg bg-[#2B1E16] hover:bg-[#3F2D22] disabled:opacity-40 font-semibold text-[#FFFFFF]"
                  >
                    {editingAddonId !== null ? 'Update Add-on' : 'Save Add-on'}
                  </button>
                  {!addonName.trim() && (
                    <p className="text-[11px] text-[#6E5A4B]">Enter an add-on name to save.</p>
                  )}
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
                        className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
                          addon.is_active
                            ? 'border-[#E3D7C5] bg-[#FFFFFF]'
                            : 'border-[#C62828]/30 bg-[#C62828]/5 opacity-80'
                        }`}
                      >
                        <span className="text-[#2B1E16] font-medium">{addon.name}</span>
                        <span className="text-[#2E7D4F] font-semibold tabular-nums">
                          {formatCurrency(addon.price_paise, currencySymbol)}
                        </span>
                        {addon.is_global && (
                          <span className="rounded bg-[#2E7D4F]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#2E7D4F]">
                            Global
                          </span>
                        )}
                        {!addon.is_active && (
                          <span className="rounded bg-[#C62828]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#C62828]">
                            (Inactive)
                          </span>
                        )}
                        {stock && (
                          <span className="text-[10px] text-[#6E5A4B]">Stock: {stock.name}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditAddon(addon)}
                          className="text-[#B83B2A] hover:underline font-semibold"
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
        </div>
      )}

      {/* TAB 3: ATPOS Printer & Status */}
      {activeTab === 'printer' && (
        <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#2B1E16]">
                ATPOS HL-300 Windows Spooler &amp; Receipt Formatting
              </h3>
              <p className="text-xs text-[#6E5A4B]">
                80mm USB thermal printer queue, live spooler status, receipt currency glyph, and test print.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={checkingPrinter}
                onClick={() => void refreshPrinterStatus()}
                className="px-3 py-2 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] disabled:opacity-50 text-xs font-semibold text-[#2B1E16] inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingPrinter ? 'animate-spin' : ''}`} />
                Refresh Status
              </button>
              <button
                type="button"
                disabled={testingPrint}
                onClick={() => void handleTestPrint()}
                className="px-3.5 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" />
                {testingPrint ? 'Printing...' : 'Test Print Bill + KOT'}
              </button>
            </div>
          </div>

          {/* Live Windows Spooler Status Card */}
          <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#6E5A4B]">Live Spooler Status</div>
              <div className="text-sm font-bold text-[#2B1E16]">
                {printerStatus?.printerName ?? (form.printer_name || 'ATPOS HL-300')}
              </div>
              {printerStatus?.detail && (
                <div className="text-xs text-[#6E5A4B]">{printerStatus.detail}</div>
              )}
            </div>

            <div>
              {checkingPrinter && !printerStatus ? (
                <span className="rounded-full bg-[#F3EADA] border border-[#E3D7C5] px-3 py-1 text-xs font-semibold text-[#6E5A4B]">
                  Checking Spooler...
                </span>
              ) : printerStatus?.status === 'READY' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#2E7D4F]/15 border border-[#2E7D4F]/30 px-3 py-1 text-xs font-bold text-[#2E7D4F]">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Ready
                </span>
              ) : printerStatus?.status === 'VIRTUAL_PREVIEW' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#D98A1F]/15 border border-[#D98A1F]/40 px-3 py-1 text-xs font-bold text-[#2B1E16]">
                  Virtual Preview
                </span>
              ) : printerStatus?.status === 'OFFLINE' || printerStatus?.status === 'NOT_FOUND' ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#C62828]/15 border border-[#C62828]/30 px-3 py-1 text-xs font-bold text-[#C62828]">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {printerStatus.status === 'OFFLINE' ? 'Offline' : 'Not Found'}
                </span>
              ) : (
                <span className="rounded-full bg-[#F3EADA] border border-[#E3D7C5] px-3 py-1 text-xs font-semibold text-[#6E5A4B]">
                  Unknown
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div>
              <label htmlFor="set-printer-name" className="block font-medium text-[#6E5A4B] mb-1">
                Windows Printer Queue Name
              </label>
              <input
                id="set-printer-name"
                type="text"
                value={form.printer_name}
                onChange={(e) => updateField('printer_name', e.target.value)}
                className={inputCls}
              />
              <p className="mt-1 text-[11px] text-[#6E5A4B]">
                Must match the exact Windows Raw Print Spooler queue name (default: ATPOS HL-300).
              </p>
            </div>

            <div>
              <span className="block font-medium text-[#6E5A4B] mb-1">
                Thermal Paper Width
              </span>
              <div className="flex gap-2">
                {(['80', '58'] as const).map((w) => (
                  <button
                    key={w}
                    id={`set-printer-width-${w}`}
                    type="button"
                    onClick={() => updateField('printer_width_mm', w)}
                    className={`flex-1 py-2 rounded-lg border font-bold text-xs transition-colors ${
                      form.printer_width_mm === w
                        ? 'border-[#D98A1F] bg-[#D98A1F]/15 text-[#2B1E16]'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#6E5A4B] hover:bg-[#F3EADA]'
                    }`}
                  >
                    {w}mm
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-[#6E5A4B]">
                80mm prints 48 chars/line; 58mm prints 32 chars/line.
              </p>
            </div>

            <div>
              <span className="block font-medium text-[#6E5A4B] mb-1">
                Receipt Currency Symbol (Thermal ESC/POS &amp; PDF)
              </span>
              <div className="flex gap-2">
                {(['Rs.', '₹'] as const).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => updateField('currency_symbol', sym)}
                    className={`flex-1 py-2 rounded-lg border font-bold text-xs transition-colors ${
                      form.currency_symbol === sym
                        ? 'border-[#D98A1F] bg-[#D98A1F]/15 text-[#2B1E16]'
                        : 'border-[#E3D7C5] bg-[#FFFFFF] text-[#6E5A4B] hover:bg-[#F3EADA]'
                    }`}
                  >
                    {sym}
                  </button>
                ))}
              </div>
              {form.currency_symbol === '₹' && (
                <p className="mt-1.5 rounded-lg border border-[#D98A1F]/40 bg-[#D98A1F]/10 px-2.5 py-1.5 text-[11px] text-[#2B1E16]">
                  80mm thermal receipts print <strong>₹</strong> using a custom ESC/POS glyph; PDF
                  receipts print <strong>Rs.</strong> and the POS screen displays ₹.
                </p>
              )}
            </div>
          </div>

          {/* Monochrome BMP Receipt Logo */}
          <div className="border-t border-[#E3D7C5] pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-bold text-[#2B1E16]">Thermal Receipt Logo (1-Bit BMP)</h4>
                <p className="text-[11px] text-[#6E5A4B]">
                  Select a 1-bit monochrome <code>.bmp</code> logo for the top of 80mm ATPOS bills (remember to click Save Settings).
                </p>
              </div>
              {form.logo_path.trim() && (
                <span className="rounded-full bg-[#2E7D4F]/10 border border-[#2E7D4F]/30 px-2.5 py-0.5 text-[11px] font-semibold text-[#2E7D4F]">
                  BMP Logo Configured
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="w-12 h-12 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] flex items-center justify-center shrink-0 overflow-hidden">
                {form.logo_path.trim() ? (
                  <span className="text-[10px] font-bold text-[#2B1E16] text-center px-1">
                    BMP
                  </span>
                ) : (
                  <ImageIcon className="w-5 h-5 text-[#6E5A4B]" />
                )}
              </div>
              <div className="flex-1 min-w-[220px]">
                <label htmlFor="set-logo-path" className="block font-medium text-[#6E5A4B] mb-1">
                  1-Bit Monochrome BMP Logo Path
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="set-logo-path"
                    type="text"
                    value={form.logo_path}
                    onChange={(e) => updateField('logo_path', e.target.value)}
                    placeholder="C:\RetroPOS\logo.bmp"
                    className={`${inputCls} flex-1 min-w-0`}
                  />
                  <button
                    type="button"
                    aria-label="Browse logo file"
                    onClick={() => void handleBrowseLogo()}
                    className="px-3 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold inline-flex items-center gap-1"
                  >
                    <FolderOpen className="w-4 h-4" /> Browse
                  </button>
                  {form.logo_path.trim() && (
                    <button
                      type="button"
                      onClick={() => updateField('logo_path', '')}
                      className="px-3 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[#6E5A4B] font-semibold"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: Backups */}
      {activeTab === 'backups' && (
        <div className="space-y-4">
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#2B1E16]">SQLite Rolling Backups</h3>
                <p className="text-xs text-[#6E5A4B]">
                  Atomic online snapshots via SQLite <code>.backup()</code> with configurable folder and retention.
                </p>
              </div>
              <button
                type="button"
                disabled={backingUp}
                onClick={() => void handleBackupNow()}
                className="px-4 py-2 rounded-lg bg-[#2E7D4F] hover:bg-[#256640] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] flex items-center gap-1.5"
              >
                <DatabaseBackup className="w-4 h-4" />
                {backingUp ? 'Backing Up...' : 'Run Backup Now'}
              </button>
            </div>

            {/* Backup Status Summary */}
            <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <div className="text-[#6E5A4B] font-medium">Last Backup</div>
                <div className="font-bold text-[#2B1E16] mt-0.5 tabular-nums">
                  {checkingBackup && !backupStatus
                    ? 'Checking...'
                    : backupStatus?.lastBackupAt
                      ? new Date(backupStatus.lastBackupAt).toLocaleString()
                      : 'No backups found yet'}
                </div>
              </div>
              <div>
                <div className="text-[#6E5A4B] font-medium">Snapshots in Folder</div>
                <div className="font-bold text-[#2B1E16] mt-0.5 tabular-nums">
                  {backupStatus?.count ?? 0}
                </div>
              </div>
              <div>
                <div className="text-[#6E5A4B] font-medium">Latest File</div>
                <div className="font-mono text-[11px] text-[#2B1E16] mt-0.5 truncate">
                  {backupStatus?.lastBackupPath ?? '—'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="md:col-span-2">
                <label htmlFor="set-backup-dir" className="block font-medium text-[#6E5A4B] mb-1">
                  SQLite Backup Folder
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="set-backup-dir"
                    type="text"
                    value={form.backup_dir}
                    onChange={(e) => updateField('backup_dir', e.target.value)}
                    placeholder="Leave blank for default userData backups folder"
                    className={`${inputCls} flex-1 min-w-0`}
                  />
                  <button
                    type="button"
                    aria-label="Browse backup folder"
                    onClick={() => void handleBrowseBackupDir()}
                    className="px-3 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] text-[#2B1E16] font-semibold inline-flex items-center gap-1"
                  >
                    <FolderOpen className="w-4 h-4" /> Browse
                  </button>
                  {form.backup_dir.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        if (form.backup_dir !== '') {
                          skipNextBackupDebounceRef.current = true;
                        }
                        updateField('backup_dir', '');
                        void refreshBackupStatus('');
                      }}
                      className="px-3 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[#6E5A4B] font-semibold"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="set-backup-retention"
                  className="block font-medium text-[#6E5A4B] mb-1"
                >
                  Backup Retention (Days)
                </label>
                <input
                  id="set-backup-retention"
                  type="text"
                  inputMode="numeric"
                  value={form.backup_retention_days}
                  onChange={(e) => updateField('backup_retention_days', e.target.value)}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>
          </section>

          {/* App Updates (Owner-only) */}
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#2B1E16]">App Updates</h3>
                <p className="text-[#6E5A4B]">
                  Current version{' '}
                  <span className="font-bold tabular-nums text-[#2B1E16]">
                    v{updateStatus?.currentVersion ?? '—'}
                  </span>
                  . New versions download quietly in the background when online.
                </p>
              </div>
              <button
                type="button"
                disabled={checkingUpdate || updateInProgress || updateStatus?.state === 'unsupported' || updateStatus?.state === 'downloaded'}
                onClick={() => void handleCheckForUpdates()}
                className="px-4 py-2 rounded-lg border border-[#E3D7C5] bg-[#F3EADA] hover:bg-[#E3D7C5] disabled:opacity-50 text-xs font-bold text-[#2B1E16] inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-4 h-4 ${checkingUpdate ? 'animate-spin' : ''}`} />
                {checkingUpdate ? 'Checking...' : 'Check for Updates'}
              </button>
            </div>

            <div role="status" className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] px-4 py-3 text-[#2B1E16]">
              {!updateStatus && 'Loading update status...'}
              {updateStatus?.state === 'idle' && 'Waiting for the next automatic check.'}
              {updateStatus?.state === 'checking' && 'Checking GitHub for a new version...'}
              {updateStatus?.state === 'up-to-date' && 'You are on the latest version.'}
              {updateStatus?.state === 'available' &&
                `Update v${updateStatus.availableVersion ?? ''} found — starting download...`}
              {updateStatus?.state === 'downloading' &&
                `Downloading v${updateStatus.availableVersion ?? ''} (${updateStatus.progressPercent ?? 0}%)`}
              {updateStatus?.state === 'downloaded' &&
                `Update v${updateStatus.availableVersion ?? ''} is ready to install.`}
              {(updateStatus?.state === 'unsupported' || updateStatus?.state === 'error') && updateStatus.error}
            </div>

            {updateStatus?.state === 'downloaded' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[#6E5A4B]">
                  Finish any open bills first. Your orders, menu, photos and settings stay safe.
                </p>
                <button
                  type="button"
                  disabled={installingUpdate}
                  onClick={() => void handleInstallUpdate()}
                  className="px-4 py-2.5 rounded-lg bg-[#2E7D4F] hover:bg-[#256640] active:scale-[0.98] disabled:opacity-50 text-xs font-bold text-[#FFFFFF] inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  {installingUpdate ? 'Restarting...' : 'Restart & Install Update'}
                </button>
              </div>
            )}
          </section>

          {/* Launch Day Reset */}
          <section className="rounded-lg border border-[#C62828]/35 bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-3 text-xs">
            <h3 className="text-sm font-bold text-[#C62828]">Launch Day Reset</h3>
            <p className="text-[#6E5A4B]">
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
                    await onOpenOrdersUpdated?.();
                    setOwnerActionModal(null);
                    onStatusMessage('Test orders cleared & invoice counters reset for launch day');
                  },
                })
              }
              className="px-4 py-2.5 rounded-lg bg-[#C62828] hover:bg-[#A61E1E] text-xs font-bold text-[#FFFFFF] inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-4 h-4" /> Reset Test Orders for Launch Day
            </button>
          </section>
        </div>
      )}

      {/* TAB 5: Staff PINs */}
      {activeTab === 'staff' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Cashier PIN Card */}
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-3 text-xs">
            <div>
              <h3 className="text-sm font-bold text-[#2B1E16]">Cashier PIN</h3>
              <p className="text-[#6E5A4B] mt-0.5">
                Used by counter staff to unlock billing, Orders, and Menu Availability.
              </p>
            </div>

            {cashierUsers.length > 1 && (
              <div>
                <label htmlFor="cashier-user-select" className="block font-medium text-[#6E5A4B] mb-1">
                  Select Cashier
                </label>
                <select
                  id="cashier-user-select"
                  value={cashierTarget?.id ?? 0}
                  onChange={(e) => setCashierTargetId(Number(e.target.value))}
                  className={inputCls}
                >
                  {cashierUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="cashier-new-pin" className="block font-medium text-[#6E5A4B] mb-1">
                New Cashier PIN (4 digits)
              </label>
              <input
                id="cashier-new-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                maxLength={4}
                value={cashierNewPin}
                onChange={(e) => setCashierNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onPaste={(e) => {
                  e.preventDefault();
                  const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                  if (res.ok) {
                    setCashierNewPin(res.value);
                    setErrorBanner(null);
                  } else {
                    setErrorBanner(res.error);
                  }
                }}
                placeholder="Enter 4-digit Cashier PIN"
                className={inputCls}
              />
            </div>

            <div>
              <label htmlFor="cashier-confirm-pin" className="block font-medium text-[#6E5A4B] mb-1">
                Confirm New Cashier PIN
              </label>
              <input
                id="cashier-confirm-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                maxLength={4}
                value={cashierConfirmPin}
                onChange={(e) => setCashierConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onPaste={(e) => {
                  e.preventDefault();
                  const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                  if (res.ok) {
                    setCashierConfirmPin(res.value);
                    setErrorBanner(null);
                  } else {
                    setErrorBanner(res.error);
                  }
                }}
                placeholder="Re-enter Cashier PIN"
                className={inputCls}
              />
            </div>

            {cashierNewPin && !PIN_RE.test(cashierNewPin) && (
              <p className="text-[11px] font-medium text-[#C62828]">
                Cashier PIN must be 4 digits.
              </p>
            )}

            {PIN_RE.test(cashierNewPin) && !cashierConfirmPin && (
              <p className="text-[11px] text-[#6E5A4B]">
                Re-enter the new Cashier PIN to confirm.
              </p>
            )}

            {cashierConfirmPin && cashierNewPin !== cashierConfirmPin && (
              <p className="text-[11px] font-medium text-[#C62828]">
                Cashier PINs do not match.
              </p>
            )}

            <button
              type="button"
              disabled={
                staffLoading ||
                !cashierTarget ||
                !PIN_RE.test(cashierNewPin) ||
                cashierNewPin !== cashierConfirmPin
              }
              onClick={() =>
                handleUpdatePinSubmit(
                  cashierTarget,
                  cashierNewPin,
                  cashierConfirmPin,
                  'Cashier',
                  () => {
                    setCashierNewPin('');
                    setCashierConfirmPin('');
                  },
                )
              }
              className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-40 font-bold text-[#FFFFFF]"
            >
              {staffLoading ? 'Loading Staff...' : 'Update Cashier PIN'}
            </button>

            {staffLoading ? (
              <p className="text-[11px] text-[#6E5A4B]">Loading staff accounts...</p>
            ) : (
              !cashierTarget && (
                <p className="text-[11px] text-[#6E5A4B]">No active Cashier account loaded.</p>
              )
            )}
          </section>

          {/* Owner PIN Card */}
          <section className="rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_2px_8px_rgba(43,30,22,0.06)] space-y-3 text-xs">
            <div>
              <h3 className="text-sm font-bold text-[#2B1E16]">Owner PIN</h3>
              <p className="text-[#6E5A4B] mt-0.5">
                Authorizes Raw Stock, Reports, Settings, Voids, Cancel KOT, and Discounts. Updating
                immediately syncs your active session PIN.
              </p>
            </div>

            <div>
              <label htmlFor="owner-new-pin" className="block font-medium text-[#6E5A4B] mb-1">
                New Owner PIN (4 digits)
              </label>
              <input
                id="owner-new-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                maxLength={4}
                value={ownerNewPin}
                onChange={(e) => setOwnerNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onPaste={(e) => {
                  e.preventDefault();
                  const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                  if (res.ok) {
                    setOwnerNewPin(res.value);
                    setErrorBanner(null);
                  } else {
                    setErrorBanner(res.error);
                  }
                }}
                placeholder="Enter 4-digit Owner PIN"
                className={inputCls}
              />
            </div>

            <div>
              <label htmlFor="owner-confirm-pin" className="block font-medium text-[#6E5A4B] mb-1">
                Confirm New Owner PIN
              </label>
              <input
                id="owner-confirm-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                maxLength={4}
                value={ownerConfirmPin}
                onChange={(e) => setOwnerConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                onPaste={(e) => {
                  e.preventDefault();
                  const res = parseStrict4DigitPinPaste(e.clipboardData.getData('text'));
                  if (res.ok) {
                    setOwnerConfirmPin(res.value);
                    setErrorBanner(null);
                  } else {
                    setErrorBanner(res.error);
                  }
                }}
                placeholder="Re-enter Owner PIN"
                className={inputCls}
              />
            </div>

            {ownerNewPin && !PIN_RE.test(ownerNewPin) && (
              <p className="text-[11px] font-medium text-[#C62828]">
                Owner PIN must be 4 digits.
              </p>
            )}

            {PIN_RE.test(ownerNewPin) && !ownerConfirmPin && (
              <p className="text-[11px] text-[#6E5A4B]">
                Re-enter the new Owner PIN to confirm.
              </p>
            )}

            {ownerConfirmPin && ownerNewPin !== ownerConfirmPin && (
              <p className="text-[11px] font-medium text-[#C62828]">
                Owner PINs do not match.
              </p>
            )}

            <button
              type="button"
              disabled={
                staffLoading ||
                !ownerUser ||
                !PIN_RE.test(ownerNewPin) ||
                ownerNewPin !== ownerConfirmPin
              }
              onClick={() =>
                handleUpdatePinSubmit(
                  ownerUser,
                  ownerNewPin,
                  ownerConfirmPin,
                  'Owner',
                  () => {
                    setOwnerNewPin('');
                    setOwnerConfirmPin('');
                  },
                )
              }
              className="px-4 py-2 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] disabled:opacity-40 font-bold text-[#FFFFFF]"
            >
              {staffLoading ? 'Loading Staff...' : 'Update Owner PIN'}
            </button>

            {staffLoading ? (
              <p className="text-[11px] text-[#6E5A4B]">Loading staff accounts...</p>
            ) : (
              !ownerUser && (
                <p className="text-[11px] text-[#6E5A4B]">No active Owner account loaded.</p>
              )
            )}
          </section>
        </div>
      )}

      {/* Variant Manager Modal */}
      {variantTargetItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B1E16]/45 backdrop-blur-xs p-4">
          <div
            ref={variantDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`Manage Variants — ${variantTargetItem.name}`}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#E3D7C5] bg-[#FFFFFF] p-5 shadow-[0_8px_24px_rgba(43,30,22,0.18)] space-y-4 text-xs focus:outline-none"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#2B1E16]">
                  Variants — {variantTargetItem.name}
                </h3>
                <p className="text-[#6E5A4B]">
                  Add, edit, or reactivate variants and link AUTO_SALE inventory items.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close variant manager"
                onClick={() => setVariantTargetItemId(null)}
                className="text-[#6E5A4B] hover:text-[#2B1E16] p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-48 overflow-auto rounded-lg border border-[#E3D7C5]">
              <table className="w-full text-left">
                <thead className="bg-[#F3EADA] text-[#6E5A4B] border-b border-[#E3D7C5] font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-2">Variant</th>
                    <th scope="col" className="px-3 py-2 text-right">Dine-In</th>
                    <th scope="col" className="px-3 py-2 text-right">Takeaway</th>
                    <th scope="col" className="px-3 py-2 text-right">Swiggy</th>
                    <th scope="col" className="px-3 py-2 text-right">Zomato</th>
                    <th scope="col" className="px-3 py-2">Stock</th>
                    <th scope="col" className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3D7C5]">
                  {variantTargetItem.variants.map((v) => {
                    const inv = v.stock_item_id ? inventoryById.get(v.stock_item_id) : undefined;
                    return (
                      <tr key={v.id} className={!v.is_active ? 'bg-[#C62828]/5' : ''}>
                        <td className="px-3 py-2 text-[#2B1E16] font-medium">
                          <span>{v.name}</span>
                          {!v.is_active && (
                            <span className="ml-1.5 rounded bg-[#C62828]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#C62828]">
                              (Inactive)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrency(v.dine_in_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrency(v.takeaway_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrency(v.swiggy_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrency(v.zomato_price_paise, currencySymbol)}
                        </td>
                        <td className="px-3 py-2 text-[#6E5A4B]">{inv ? inv.name : '—'}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => startEditVariant(v)}
                            className="text-[#B83B2A] hover:underline font-semibold"
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {variantTargetItem.variants.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-4 text-center text-[#6E5A4B]">
                        No variants yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#2B1E16]">
                  {editingVariantId !== null ? 'Edit Variant' : 'Add Variant'}
                </span>
                {editingVariantId !== null && (
                  <button
                    type="button"
                    onClick={resetVariantForm}
                    className="text-[#6E5A4B] hover:text-[#2B1E16] underline"
                  >
                    Cancel Variant Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <div>
                  <label htmlFor="var-name" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Variant Name
                  </label>
                  <input
                    id="var-name"
                    type="text"
                    value={variantName}
                    onChange={(e) => setVariantName(e.target.value)}
                    placeholder="e.g. Large"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label htmlFor="var-dinein" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Dine-In ({currencySymbol})
                  </label>
                  <input
                    id="var-dinein"
                    type="text"
                    inputMode="decimal"
                    value={variantDineInRs}
                    onChange={(e) => setVariantDineInRs(e.target.value)}
                    className={`${inputCls} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="var-takeaway" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Takeaway ({currencySymbol})
                  </label>
                  <input
                    id="var-takeaway"
                    type="text"
                    inputMode="decimal"
                    value={variantTakeawayRs}
                    onChange={(e) => setVariantTakeawayRs(e.target.value)}
                    placeholder="Optional"
                    className={`${inputCls} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="var-swiggy" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Swiggy ({currencySymbol})
                  </label>
                  <input
                    id="var-swiggy"
                    type="text"
                    inputMode="decimal"
                    value={variantSwiggyRs}
                    onChange={(e) => setVariantSwiggyRs(e.target.value)}
                    placeholder="Optional"
                    className={`${inputCls} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="var-zomato" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Zomato ({currencySymbol})
                  </label>
                  <input
                    id="var-zomato"
                    type="text"
                    inputMode="decimal"
                    value={variantZomatoRs}
                    onChange={(e) => setVariantZomatoRs(e.target.value)}
                    placeholder="Optional"
                    className={`${inputCls} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor="var-stock" className="block text-[11px] font-medium text-[#6E5A4B] mb-1">
                    Linked Stock Item
                  </label>
                  <select
                    id="var-stock"
                    value={variantStockItemId}
                    onChange={(e) => setVariantStockItemId(e.target.value)}
                    className={inputCls}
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
                <label className="inline-flex items-center gap-1.5 text-[#2B1E16]">
                  <input
                    type="checkbox"
                    checked={variantIsActive}
                    onChange={(e) => setVariantIsActive(e.target.checked)}
                    className="accent-[#D98A1F]"
                  />
                  Variant Active
                </label>
              )}

              {variantError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#C62828]/30 bg-[#C62828]/10 px-3 py-2 text-xs text-[#C62828]"
                >
                  {variantError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setVariantTargetItemId(null)}
                  className="px-3.5 py-1.5 rounded-lg border border-[#E3D7C5] bg-[#FFFFFF] hover:bg-[#F3EADA] text-[#6E5A4B] font-semibold"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleSaveVariantClick}
                  className="px-3.5 py-1.5 rounded-lg bg-[#B83B2A] hover:bg-[#9A2F20] font-bold text-[#FFFFFF]"
                >
                  {editingVariantId !== null ? 'Update Variant' : 'Save Variant'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingCrop && (
        <ImageCropModal
          isOpen={Boolean(pendingCrop)}
          itemName={pendingCrop.item.name}
          imageSrc={pendingCrop.imageSrc}
          outputMime={pendingCrop.outputMime}
          busy={photoBusyItemId === pendingCrop.item.id}
          onSaveCropped={async (dataUrl) => {
            await submitItemPhoto(
              pendingCrop.item,
              dataUrl,
              `Cropped photo saved for "${pendingCrop.item.name}"`,
            );
            setPendingCrop(null);
          }}
          onUseFullImage={
            pendingCrop.originalPath
              ? async () => {
                  const fullPath = pendingCrop.originalPath!;
                  await submitItemPhoto(
                    pendingCrop.item,
                    fullPath,
                    `Photo uploaded for "${pendingCrop.item.name}"`,
                  );
                  setPendingCrop(null);
                }
              : undefined
          }
          onCancel={() => setPendingCrop(null)}
        />
      )}

      {ownerActionModal && (
        <OwnerPinModal
          title={ownerActionModal.title}
          description={ownerActionModal.description}
          confirmLabel={ownerActionModal.confirmLabel}
          onCancel={() => setOwnerActionModal(null)}
          onConfirm={async (pin) => {
            try {
              await ownerActionModal.onConfirm(pin);
            } catch (err) {
              throw new Error(humanizePosError(err, 'Action failed'));
            }
          }}
        />
      )}
    </div>
  );
}
