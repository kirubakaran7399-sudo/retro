import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  ClipboardList,
  Lock,
  Package,
  Printer,
  Settings,
  ShoppingBag,
  X,
} from 'lucide-react';
import type { OrderWithItems, RestaurantSettings, StaffSession } from '@retro/shared';
import type { CatalogData, PrintJobOutcome } from '../shared/posApi';
import { InventoryView } from './components/InventoryView';
import { OrdersHistory } from './components/OrdersHistory';
import { OwnerPinModal } from './components/OwnerPinModal';
import { PinLock } from './components/PinLock';
import { PosBilling } from './components/PosBilling';
import { ReportsView } from './components/ReportsView';
import { SettingsAndMenuView } from './components/SettingsAndMenuView';

type AppTab = 'billing' | 'orders' | 'inventory' | 'reports' | 'settings';

interface FailedPrintToast {
  id: string;
  label: string;
  error: string;
  rawBase64?: string;
  retrying: boolean;
}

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
  currency_symbol: 'Rs.',
  logo_path: '',
  backup_dir: '',
  backup_retention_days: 30,
  relay_url: '',
  relay_secret: '',
  whatsapp_template_name: 'retro_bill_receipt',
};

export default function App() {
  const [session, setSession] = useState<StaffSession | null>(null);
  const [ownerPin, setOwnerPin] = useState<string | null>(null);
  const [pendingOwnerTab, setPendingOwnerTab] = useState<AppTab | null>(null);

  const [activeTab, setActiveTab] = useState<AppTab>('billing');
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
  const statusIdRef = useRef(0);

  const showStatusMessage = useCallback((text: string) => {
    statusIdRef.current += 1;
    setStatusMessage({ id: statusIdRef.current, text });
  }, []);

  const refreshCatalog = useCallback(async () => {
    const data = await window.posApi.getCatalog();
    setCatalog(data);
  }, []);

  const refreshOpenOrders = useCallback(async () => {
    const data = await window.posApi.getOpenOrders();
    setOpenOrders(data);
  }, []);

  useEffect(() => {
    void window.posApi
      .getSettings()
      .then(setSettings)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!session) {
      setBootstrapError(null);
      return;
    }
    setBootstrapError(null);
    void Promise.all([
      window.posApi.getSettings().then(setSettings),
      refreshCatalog(),
      refreshOpenOrders(),
    ]).catch((err) => {
      setBootstrapError(
        err instanceof Error ? err.message : 'Failed to load POS startup data',
      );
    });
  }, [session, refreshCatalog, refreshOpenOrders]);

  useEffect(() => {
    if (!statusMessage) return;
    const timer = setTimeout(() => setStatusMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [statusMessage]);

  function handlePrintResults(results: PrintJobOutcome[]) {
    const failed = results.filter((r) => !r.ok);
    if (failed.length === 0) return;

    setFailedPrints((prev) => [
      ...prev,
      ...failed.map((f) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        label: f.label,
        error: f.error ?? (f.timedOut ? 'Print timed out' : 'Printer error'),
        rawBase64: f.rawBase64,
        retrying: false,
      })),
    ]);
  }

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
                  error: outcome.error ?? 'Print retry failed',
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
                error: err instanceof Error ? err.message : 'Retry failed',
              }
            : t,
        ),
      );
    }
  }

  function handleSelectTab(tab: AppTab) {
    const ownerOnly = tab === 'inventory' || tab === 'reports' || tab === 'settings';
    if (ownerOnly && session?.role !== 'OWNER' && !ownerPin) {
      setPendingOwnerTab(tab);
      return;
    }
    if (!ownerOnly && session?.role !== 'OWNER') {
      setOwnerPin(null);
    }
    setActiveTab(tab);
  }

  function handleLock() {
    setSession(null);
    setOwnerPin(null);
    setPendingOwnerTab(null);
    setBootstrapError(null);
    setStatusMessage(null);
    setActiveTab('billing');
  }

  if (!session) {
    return (
      <PinLock
        restaurantName={settings.restaurant_name}
        onUnlock={(unlocked, enteredPin) => {
          setSession(unlocked);
          setOwnerPin(unlocked.role === 'OWNER' ? enteredPin : null);
        }}
      />
    );
  }

  const currencySymbol = settings.currency_symbol || 'Rs.';

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* Top Navigation */}
      <header className="shrink-0 border-b border-slate-800 bg-slate-900 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="font-extrabold tracking-wide text-amber-400 text-sm">
            {settings.restaurant_name}
          </div>
          <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-300">
            {session.name} ({session.role})
          </span>
        </div>

        <nav className="flex flex-wrap items-center gap-1.5" aria-label="Main navigation">
          {(
            [
              { id: 'billing', label: 'Billing', icon: ShoppingBag },
              { id: 'orders', label: 'Orders', icon: ClipboardList },
              { id: 'inventory', label: 'Inventory', icon: Package },
              { id: 'reports', label: 'Reports', icon: BarChart3 },
              { id: 'settings', label: 'Settings & Menu', icon: Settings },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectTab(id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                  active
                    ? 'bg-amber-500 text-slate-950 font-bold'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={handleLock}
          className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-semibold text-slate-300 flex items-center gap-1.5"
        >
          <Lock className="w-3.5 h-3.5" /> Lock
        </button>
      </header>

      {bootstrapError && (
        <div
          role="alert"
          className="shrink-0 mx-4 mt-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>Failed to load POS data: {bootstrapError}</span>
          </div>
          <button
            type="button"
            onClick={() => setBootstrapError(null)}
            aria-label="Dismiss error"
            className="text-rose-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className={activeTab === 'billing' ? 'flex-1 min-h-0 flex' : 'hidden'}>
          <PosBilling
            session={session}
            catalog={catalog}
            settings={settings}
            openOrders={openOrders}
            isActiveTab={activeTab === 'billing'}
            externalModalOpen={Boolean(pendingOwnerTab)}
            onRefreshOpenOrders={refreshOpenOrders}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
          />
        </div>

        {activeTab === 'orders' && (
          <OrdersHistory
            currencySymbol={currencySymbol}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'inventory' && ownerPin !== null && (
          <InventoryView
            ownerPin={ownerPin}
            currencySymbol={currencySymbol}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'reports' && ownerPin !== null && (
          <ReportsView
            ownerPin={ownerPin}
            currencySymbol={currencySymbol}
            businessDayCutoffHour={settings.business_day_cutoff_hour}
            onStatusMessage={showStatusMessage}
          />
        )}

        {activeTab === 'settings' && ownerPin !== null && (
          <SettingsAndMenuView
            ownerPin={ownerPin}
            settings={settings}
            catalog={catalog}
            onSettingsUpdated={setSettings}
            onCatalogUpdated={refreshCatalog}
            onOpenOrdersUpdated={refreshOpenOrders}
            onPrintResults={handlePrintResults}
            onStatusMessage={showStatusMessage}
          />
        )}
      </main>

      {/* Status & Non-blocking Print Failure Toasts */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
        {statusMessage && (
          <div className="rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-xl">
            {statusMessage.text}
          </div>
        )}

        {failedPrints.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className="rounded-xl border border-rose-500/50 bg-slate-900/95 p-3 shadow-2xl flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="flex-1 text-xs">
              <div className="font-bold text-rose-300">Print Failed: {toast.label}</div>
              <div className="text-slate-400 mt-0.5">{toast.error}</div>
              {toast.rawBase64 && (
                <button
                  type="button"
                  disabled={toast.retrying}
                  onClick={() => void handleRetryPrint(toast)}
                  className="mt-2 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold inline-flex items-center gap-1"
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
              className="text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>

      {pendingOwnerTab && (
        <OwnerPinModal
          isOpen={Boolean(pendingOwnerTab)}
          title="Owner Authorization Required"
          description="Enter Owner PIN to access Inventory, Reports, and Settings."
          confirmLabel="Unlock Owner Views"
          onCancel={() => setPendingOwnerTab(null)}
          onConfirm={async (pin) => {
            const owner = await window.posApi.verifyOwnerPin(pin);
            if (!owner) {
              throw new Error('Invalid Owner PIN');
            }
            setOwnerPin(pin);
            setActiveTab(pendingOwnerTab);
            setPendingOwnerTab(null);
          }}
        />
      )}
    </div>
  );
}
