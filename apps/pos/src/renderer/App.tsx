import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  ClipboardList,
  Download,
  HelpCircle,
  Lock,
  Menu,
  Package,
  Printer,
  Settings,
  ShoppingBag,
  X,
} from 'lucide-react';
import type { OrderWithItems, RestaurantSettings, StaffSession } from '@retro/shared';
import type { AppUpdateStatusDto, CatalogData, PrintJobOutcome } from '../shared/posApi';
import { InventoryView } from './components/InventoryView';
import retroLogoUrl from './assets/retro-logo.png';
import { OrdersHistory } from './components/OrdersHistory';
import { OwnerPinModal } from './components/OwnerPinModal';
import { PinLock } from './components/PinLock';
import { PosBilling } from './components/PosBilling';
import { ReportsView } from './components/ReportsView';
import { SettingsAndMenuView, type SettingsTab } from './components/SettingsAndMenuView';
import { ShortcutsModal } from './components/ShortcutsModal';
import { ConfirmModal, humanizePosError } from './utils/posUi';

type AppTab = 'billing' | 'orders' | 'inventory' | 'reports' | 'settings';

interface FailedPrintToast {
  id: string;
  label: string;
  error: string;
  rawBase64?: string;
  retrying: boolean;
}

const UI_CURRENCY_SYMBOL = '₹';

const DEFAULT_FALLBACK_SETTINGS: RestaurantSettings = {
  restaurant_name: 'THE RETRO CAFETERIA',
  address: '',
  phone: '',
  gstin: '',
  fssai_license: '',
  sac_code: '996331',
  place_of_supply: '',
  invoice_prefix: 'RC',
  credit_note_prefix: 'CN',
  aggregator_prefix: 'AGG',
  business_day_cutoff_hour: 4,
  printer_name: 'ATPOS HL-300',
  printer_width_mm: 80,
  gst_enabled: true,
  currency_symbol: 'Rs.',
  logo_path: '',
  receipt_footer: '',
  backup_dir: '',
  backup_retention_days: 30,
  relay_url: '',
  relay_secret: '',
  whatsapp_template_name: 'retro_bill_receipt',
};

const NAV_ITEMS = [
  { id: 'billing', label: 'Billing', icon: ShoppingBag },
  { id: 'orders', label: 'Orders', icon: ClipboardList },
  { id: 'inventory', label: 'Inventory', icon: Package },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const;

export default function App() {
  const [session, setSession] = useState<StaffSession | null>(null);
  const [ownerPin, setOwnerPin] = useState<string | null>(null);
  const [pendingOwnerTab, setPendingOwnerTab] = useState<AppTab | null>(null);
  const [requestingInventoryOwnerPin, setRequestingInventoryOwnerPin] = useState(false);

  const [activeTab, setActiveTab] = useState<AppTab>('billing');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const [settings, setSettings] = useState<RestaurantSettings>(DEFAULT_FALLBACK_SETTINGS);
  const [catalog, setCatalog] = useState<CatalogData>({
    categories: [],
    items: [],
    addons: [],
  });
  const [openOrders, setOpenOrders] = useState<OrderWithItems[]>([]);
  const [failedPrints, setFailedPrints] = useState<FailedPrintToast[]>([]);
  const [statusMessage, setStatusMessage] = useState<{ id: number; text: string } | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [isBootstrapping, setIsBootstrapping] = useState(false);
  const [showLockConfirm, setShowLockConfirm] = useState(false);
  const [pendingTabDiscard, setPendingTabDiscard] = useState<AppTab | null>(null);
  const [headerUpdateStatus, setHeaderUpdateStatus] = useState<AppUpdateStatusDto | null>(null);
  const [settingsRequestedTab, setSettingsRequestedTab] = useState<{ tab: SettingsTab; nonce: number } | null>(null);
  const statusIdRef = useRef(0);
  const bootstrapSeqRef = useRef(0);
  const openOrdersSeqRef = useRef(0);
  const hasUnsavedDraftRef = useRef(false);
  const hasUnsavedSettingsRef = useRef(false);
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null);

  const showStatusMessage = useCallback((text: string) => {
    statusIdRef.current += 1;
    setStatusMessage({ id: statusIdRef.current, text });
  }, []);

  const refreshCatalog = useCallback(async () => {
    const data = await window.posApi.getCatalog();
    setCatalog(data);
  }, []);

  const refreshOpenOrders = useCallback(async () => {
    const seq = ++openOrdersSeqRef.current;
    const data = await window.posApi.getOpenOrders();
    if (seq === openOrdersSeqRef.current) {
      setOpenOrders(data);
    }
  }, []);

  useEffect(() => {
    void window.posApi
      .getSettings()
      .then((s) => setSettings({ ...s, relay_secret: '' }))
      .catch(() => undefined);
  }, []);

  const loadStartupData = useCallback(() => {
    const seq = ++bootstrapSeqRef.current;
    setIsBootstrapping(true);
    setBootstrapError(null);
    void Promise.all([
      window.posApi.getSettings().then((s) => setSettings({ ...s, relay_secret: '' })),
      refreshCatalog(),
      refreshOpenOrders(),
    ])
      .catch((err) => {
        if (bootstrapSeqRef.current !== seq) return;
        setBootstrapError(humanizePosError(err, 'Failed to load POS startup data'));
      })
      .finally(() => {
        if (bootstrapSeqRef.current !== seq) return;
        setIsBootstrapping(false);
      });
  }, [refreshCatalog, refreshOpenOrders]);

  useEffect(() => {
    if (!session) {
      bootstrapSeqRef.current += 1;
      setIsBootstrapping(false);
      setBootstrapError(null);
      return;
    }
    loadStartupData();
  }, [session, loadStartupData]);

  useEffect(() => {
    if (session?.role !== 'OWNER' || ownerPin === null || typeof window.posApi.getUpdateStatus !== 'function') {
      setHeaderUpdateStatus(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      void window.posApi
        .getUpdateStatus(ownerPin)
        .then((st) => {
          if (!cancelled) setHeaderUpdateStatus(st);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session?.role, ownerPin]);

  useEffect(() => {
    if (!statusMessage) return;
    const timer = setTimeout(() => setStatusMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [statusMessage]);

  const handlePrintResults = useCallback((results: PrintJobOutcome[]) => {
    const failed = results.filter((r) => !r.ok);
    if (failed.length === 0) return;

    setFailedPrints((prev) => [
      ...prev,
      ...failed.map((f) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        label: f.label,
        error: f.error
          ? humanizePosError(f.error, f.timedOut ? 'Print timed out' : 'Printer error')
          : f.timedOut
            ? 'Print timed out'
            : 'Printer error',
        rawBase64: f.rawBase64,
        retrying: false,
      })),
    ]);
  }, []);

  useEffect(() => {
    if (typeof window.posApi.onPrintOutcome !== 'function') return;
    return window.posApi.onPrintOutcome((outcome) => {
      handlePrintResults([outcome]);
    });
  }, [handlePrintResults]);

  useEffect(() => {
    if (!drawerOpen) return;
    drawerCloseBtnRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !showShortcuts &&
        !pendingOwnerTab &&
        !requestingInventoryOwnerPin &&
        !showLockConfirm
      ) {
        e.preventDefault();
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [drawerOpen, showShortcuts, pendingOwnerTab, requestingInventoryOwnerPin, showLockConfirm]);

  async function handleRetryPrint(toast: FailedPrintToast) {
    if (!toast.rawBase64 || toast.retrying) return;
    setFailedPrints((prev) =>
      prev.map((t) => (t.id === toast.id ? { ...t, retrying: true } : t)),
    );
    try {
      const outcome = await window.posApi.retryPrint(toast.rawBase64, toast.label);
      if (outcome.ok) {
        setFailedPrints((prev) => prev.filter((t) => t.id !== toast.id));
        showStatusMessage(`Reprinted ${toast.label}`);
      } else {
        setFailedPrints((prev) =>
          prev.map((t) =>
            t.id === toast.id
              ? {
                  ...t,
                  retrying: false,
                  error: outcome.error
                    ? humanizePosError(outcome.error, 'Print retry failed')
                    : 'Print retry failed',
                }
              : t,
          ),
        );
      }
    } catch (err) {
      setFailedPrints((prev) =>
        prev.map((t) =>
          t.id === toast.id
            ? {
                ...t,
                retrying: false,
                error: humanizePosError(err, 'Retry failed'),
              }
            : t,
        ),
      );
    }
  }

  function handleSelectTab(tab: AppTab, options?: { keepRequestedSettingsTab?: boolean; skipUnsavedCheck?: boolean }) {
    setDrawerOpen(false);
    if (tab === 'settings' && !options?.keepRequestedSettingsTab) {
      setSettingsRequestedTab(null);
    }
    if (tab === activeTab) return;

    if (activeTab === 'settings' && hasUnsavedSettingsRef.current && !options?.skipUnsavedCheck) {
      setPendingTabDiscard(tab);
      return;
    }

    const ownerOnly = tab === 'reports' || tab === 'settings';
    if (ownerOnly && session?.role !== 'OWNER') {
      setPendingOwnerTab(tab);
      return;
    }

    if (session?.role !== 'OWNER') {
      setOwnerPin(null);
      setRequestingInventoryOwnerPin(false);
    }

    setActiveTab(tab);
  }

  function performLock() {
    void window.posApi.lock?.();
    hasUnsavedDraftRef.current = false;
    hasUnsavedSettingsRef.current = false;
    setShowLockConfirm(false);
    setPendingTabDiscard(null);
    setSession(null);
    setOwnerPin(null);
    setPendingOwnerTab(null);
    setRequestingInventoryOwnerPin(false);
    setDrawerOpen(false);
    setShowShortcuts(false);
    setBootstrapError(null);
    setIsBootstrapping(false);
    setStatusMessage(null);
    setHeaderUpdateStatus(null);
    setSettingsRequestedTab(null);
    setActiveTab('billing');
  }

  function handleLock() {
    if (hasUnsavedDraftRef.current || hasUnsavedSettingsRef.current) {
      setShowLockConfirm(true);
      return;
    }
    performLock();
  }

  if (!session) {
    return (
      <PinLock
        restaurantName={settings.restaurant_name}
        pendingPrintAlertCount={failedPrints.length}
        onUnlock={(unlocked, enteredPin) => {
          setSession(unlocked);
          setOwnerPin(unlocked.role === 'OWNER' ? enteredPin : null);
        }}
      />
    );
  }

  const externalModalOpen =
    drawerOpen ||
    showShortcuts ||
    Boolean(pendingOwnerTab) ||
    requestingInventoryOwnerPin ||
    showLockConfirm;

  const visibleFailedPrints = failedPrints.slice(-3);
  const hiddenFailedPrintCount = failedPrints.length - visibleFailedPrints.length;

  return (
    <div className="h-screen flex flex-col bg-[#FBF6EE] text-[#2B1E16] overflow-hidden">
      {/* Minimal 48px Top Header Bar */}
      <header className="h-12 shrink-0 border-b border-[#E3D7C5] bg-[#FFFFFF] px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            aria-label="Open navigation menu"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
            className="w-8 h-8 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:scale-[0.98] text-[#2B1E16] flex items-center justify-center transition-all duration-150 shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>
          <img
            src={retroLogoUrl}
            alt=""
            className="w-6 h-6 object-contain shrink-0 select-none"
          />
          <span className="font-bold tracking-tight text-[#2B1E16] text-sm truncate select-none">
            {settings.restaurant_name}
          </span>
          <span className="rounded-full border border-[#E3D7C5] bg-[#FBF6EE] px-2 py-0.5 text-[10px] font-semibold text-[#6E5A4B] tabular-nums shrink-0 select-none">
            v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.9'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {session.role === 'OWNER' && ownerPin !== null && headerUpdateStatus?.state === 'downloaded' && (
            <button
              type="button"
              onClick={() => {
                setSettingsRequestedTab((prev) => ({ tab: 'backups', nonce: (prev?.nonce ?? 0) + 1 }));
                setActiveTab('settings');
              }}
              className="h-8 px-2.5 rounded-lg bg-[#2E7D4F] hover:bg-[#256640] active:scale-[0.98] text-[11px] font-bold text-[#FFFFFF] inline-flex items-center gap-1.5 transition-all duration-150"
            >
              <Download className="w-3.5 h-3.5" />
              Update v{headerUpdateStatus.availableVersion ?? ''} Ready
            </button>
          )}
          <button
            type="button"
            aria-label="Keyboard shortcuts"
            onClick={() => setShowShortcuts(true)}
            className="w-8 h-8 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:scale-[0.98] text-[#6E5A4B] hover:text-[#2B1E16] flex items-center justify-center transition-all duration-150"
          >
            <HelpCircle className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleLock}
            className="h-8 px-3 rounded-lg border border-[#E3D7C5] bg-[#FBF6EE] hover:bg-[#F3EADA] active:scale-[0.98] text-xs font-semibold text-[#2B1E16] inline-flex items-center gap-1.5 transition-all duration-150"
          >
            <Lock className="w-3.5 h-3.5 text-[#6E5A4B]" /> Lock
          </button>
        </div>
      </header>

      {/* 260px Left Slide-Out Navigation Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-[45] flex">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-[#2B1E16]/35 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="relative z-10 w-[260px] max-w-[85vw] h-full bg-[#FFFFFF] border-r border-[#E3D7C5] shadow-warm-lg flex flex-col"
          >
            <div className="px-4 py-3.5 border-b border-[#E3D7C5] bg-[#F3EADA]/65 flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <img
                  src={retroLogoUrl}
                  alt=""
                  className="w-7 h-7 object-contain shrink-0 mt-0.5 select-none"
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold tracking-tight text-[#2B1E16] truncate">
                    {settings.restaurant_name}
                  </div>
                  <div className="mt-1.5 inline-flex items-center rounded-full border border-[#E3D7C5] bg-[#FFFFFF] px-2.5 py-0.5 text-[11px] font-medium text-[#6E5A4B]">
                    {session.name} ({session.role})
                  </div>
                </div>
              </div>
              <button
                ref={drawerCloseBtnRef}
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setDrawerOpen(false)}
                className="w-7 h-7 rounded-lg text-[#6E5A4B] hover:text-[#2B1E16] hover:bg-[#FFFFFF]/80 flex items-center justify-center transition-colors duration-150 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <nav aria-label="Main navigation" className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleSelectTab(id)}
                    className={`w-full px-3 py-2.5 rounded-lg text-sm flex items-center gap-2.5 transition-all duration-150 ${
                      active
                        ? 'bg-[#D98A1F] text-[#2B1E16] font-bold shadow-warm'
                        : 'text-[#2B1E16] hover:bg-[#F3EADA] font-medium'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {bootstrapError && (
        <div
          role="alert"
          className="shrink-0 mx-4 mt-3 rounded-xl border border-[#C62828]/35 bg-[#C62828]/10 px-4 py-2.5 text-xs text-[#C62828] flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#C62828] shrink-0" />
            <span>Failed to load POS data: {bootstrapError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadStartupData}
              disabled={isBootstrapping}
              className="px-2.5 py-1 rounded-lg border border-[#C62828]/35 bg-[#FFFFFF] hover:bg-[#F3EADA] disabled:opacity-50 text-xs font-semibold text-[#C62828] transition-colors"
            >
              {isBootstrapping ? 'Retrying...' : 'Retry'}
            </button>
            <button
              type="button"
              onClick={() => setBootstrapError(null)}
              aria-label="Dismiss error"
              className="text-[#C62828]/80 hover:text-[#C62828]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div
          hidden={activeTab !== 'billing'}
          className={activeTab === 'billing' ? 'flex-1 min-h-0 flex' : 'hidden'}
        >
          <PosBilling
            session={session}
            catalog={catalog}
            settings={settings}
            openOrders={openOrders}
            isLoading={isBootstrapping}
            isActiveTab={activeTab === 'billing'}
            externalModalOpen={externalModalOpen}
            onRefreshOpenOrders={refreshOpenOrders}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
            onOpenShortcuts={() => setShowShortcuts(true)}
            onOpenSettings={() => {
              setSettingsRequestedTab((prev) => ({ tab: 'menu', nonce: (prev?.nonce ?? 0) + 1 }));
              handleSelectTab('settings', { keepRequestedSettingsTab: true });
            }}
            hasUnsavedDraftRef={hasUnsavedDraftRef}
          />
        </div>

        {activeTab === 'orders' && (
          <OrdersHistory
            currencySymbol={UI_CURRENCY_SYMBOL}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'inventory' && (
          <InventoryView
            session={session}
            ownerPin={ownerPin}
            onRequestOwnerPin={() => setRequestingInventoryOwnerPin(true)}
            onClearOwnerPin={() => {
              if (session.role !== 'OWNER') {
                setOwnerPin(null);
              }
              setRequestingInventoryOwnerPin(false);
            }}
            catalog={catalog}
            onCatalogUpdated={refreshCatalog}
            currencySymbol={UI_CURRENCY_SYMBOL}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'reports' && ownerPin !== null && (
          <ReportsView
            ownerPin={ownerPin}
            currencySymbol={UI_CURRENCY_SYMBOL}
            businessDayCutoffHour={settings.business_day_cutoff_hour}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'settings' && ownerPin !== null && (
          <SettingsAndMenuView
            ownerPin={ownerPin}
            settings={settings}
            catalog={catalog}
            currencySymbol={UI_CURRENCY_SYMBOL}
            requestedTab={settingsRequestedTab}
            onSettingsUpdated={(updated: RestaurantSettings) =>
              setSettings({ ...updated, relay_secret: '' })
            }
            onOwnerPinUpdated={(nextPin: string) => setOwnerPin(nextPin)}
            onCatalogUpdated={refreshCatalog}
            onOpenOrdersUpdated={refreshOpenOrders}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
            onDirtyChange={(dirty) => {
              hasUnsavedSettingsRef.current = dirty;
            }}
          />
        )}
      </main>

      {/* Status & Non-blocking Print Failure Toasts */}
      <div className="fixed bottom-4 left-4 z-40 flex flex-col gap-2 w-80 max-w-sm max-w-[calc(100vw-2rem)] pointer-events-none">
        {statusMessage && (
          <div
            role="status"
            className="pointer-events-none rounded-xl border border-[#2E7D4F]/35 bg-[#FFFFFF] px-4 py-2.5 text-xs font-semibold text-[#2E7D4F] shadow-warm-lg"
          >
            {statusMessage.text}
          </div>
        )}

        {visibleFailedPrints.map((toast) => (
          <div
            key={toast.id}
            role="alert"
            className="pointer-events-auto rounded-xl border border-[#C62828]/40 bg-[#FFFFFF] p-3 shadow-warm-lg flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-[#C62828] shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0 text-xs">
              <div className="font-bold text-[#C62828] break-words">Print Failed: {toast.label}</div>
              <div className="text-[#6E5A4B] mt-0.5 break-words">{toast.error}</div>
              {toast.rawBase64 && (
                <button
                  type="button"
                  disabled={toast.retrying}
                  onClick={() => void handleRetryPrint(toast)}
                  className="mt-2 px-3 py-1 rounded-lg bg-[#D98A1F] hover:bg-[#C67B14] text-[#2B1E16] font-bold inline-flex items-center gap-1 transition-colors duration-150"
                >
                  <Printer className="w-3 h-3" />
                  {toast.retrying ? 'Retrying...' : 'Retry Print'}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss print alert"
              onClick={() =>
                setFailedPrints((prev) => prev.filter((t) => t.id !== toast.id))
              }
              className="shrink-0 text-[#6E5A4B] hover:text-[#2B1E16]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}

        {hiddenFailedPrintCount > 0 && (
          <div className="pointer-events-auto rounded-xl border border-[#C62828]/35 bg-[#FFFFFF] px-3 py-2 text-xs text-[#6E5A4B] shadow-warm-lg flex items-center justify-between gap-2">
            <span className="font-medium text-[#C62828]">
              +{hiddenFailedPrintCount} more failed print{hiddenFailedPrintCount === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={() => setFailedPrints([])}
              className="shrink-0 font-semibold text-[#2B1E16] hover:text-[#C62828]"
            >
              Dismiss all
            </button>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={showLockConfirm}
        title={hasUnsavedSettingsRef.current ? 'Discard unsaved changes & lock?' : 'Discard unsaved bill & lock?'}
        message={
          hasUnsavedSettingsRef.current
            ? 'You have unsaved settings changes (such as printer name or currency). Lock POS and discard unsaved changes?'
            : 'You have unsaved items in the active bill. Lock POS and discard unsaved draft?'
        }
        confirmLabel={hasUnsavedSettingsRef.current ? 'Lock & Discard Changes' : 'Lock & Discard Draft'}
        cancelLabel="Keep Working"
        onConfirm={performLock}
        onCancel={() => setShowLockConfirm(false)}
      />

      <ConfirmModal
        isOpen={pendingTabDiscard !== null}
        title="Discard unsaved settings?"
        message="You have unsaved changes in Settings & Menu (such as printer queue name or currency). Leaving now will discard them."
        confirmLabel="Discard & Leave"
        cancelLabel="Stay & Save"
        onConfirm={() => {
          const target = pendingTabDiscard;
          hasUnsavedSettingsRef.current = false;
          setPendingTabDiscard(null);
          if (target) {
            handleSelectTab(target, { skipUnsavedCheck: true });
          }
        }}
        onCancel={() => setPendingTabDiscard(null)}
      />

      <ShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />

      {pendingOwnerTab && (
        <OwnerPinModal
          isOpen={Boolean(pendingOwnerTab)}
          title="Owner Authorization Required"
          description="Enter Owner PIN to access Reports and Settings."
          confirmLabel="Unlock Owner Views"
          onCancel={() => {
            if (pendingOwnerTab === 'settings') {
              setSettingsRequestedTab(null);
            }
            setPendingOwnerTab(null);
          }}
          onConfirm={async (pin) => {
            let owner: Awaited<ReturnType<typeof window.posApi.verifyOwnerPin>>;
            try {
              owner = await window.posApi.verifyOwnerPin(pin);
            } catch (err) {
              throw new Error(humanizePosError(err, 'Unable to verify Owner PIN.'));
            }
            if (!owner) {
              throw new Error('Invalid Owner PIN');
            }
            setOwnerPin(pin);
            setActiveTab(pendingOwnerTab);
            setPendingOwnerTab(null);
          }}
        />
      )}

      {requestingInventoryOwnerPin && (
        <OwnerPinModal
          isOpen={requestingInventoryOwnerPin}
          title="Owner Authorization Required"
          description="Enter Owner PIN to access Raw Stock & Valuation."
          confirmLabel="Unlock Raw Stock"
          onCancel={() => setRequestingInventoryOwnerPin(false)}
          onConfirm={async (pin) => {
            let owner: Awaited<ReturnType<typeof window.posApi.verifyOwnerPin>>;
            try {
              owner = await window.posApi.verifyOwnerPin(pin);
            } catch (err) {
              throw new Error(humanizePosError(err, 'Unable to verify Owner PIN.'));
            }
            if (!owner) {
              throw new Error('Invalid Owner PIN');
            }
            setOwnerPin(pin);
            setRequestingInventoryOwnerPin(false);
          }}
        />
      )}
    </div>
  );
}
