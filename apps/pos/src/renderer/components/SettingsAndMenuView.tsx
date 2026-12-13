import { useEffect, useState } from 'react';
import {
  DatabaseBackup,
  FolderOpen,
  Printer,
  RotateCcw,
  Save,
  Upload,
} from 'lucide-react';
import {
  formatCurrency,
  type MenuImportPayload,
  type RestaurantSettings,
  type StaffUser,
} from '@retro/shared';
import type { CatalogData, PrintJobOutcome } from '../../shared/posApi';
import { OwnerPinModal } from './OwnerPinModal';

interface SettingsAndMenuViewProps {
  settings: RestaurantSettings;
  catalog: CatalogData;
  onSettingsUpdated: (updated: RestaurantSettings) => void;
  onCatalogUpdated: () => Promise<void>;
  onOpenOrdersUpdated: () => Promise<void>;
  onPrintResults: (results: PrintJobOutcome[]) => void;
  onStatusMessage: (msg: string) => void;
}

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

export function SettingsAndMenuView({
  settings,
  catalog,
  onSettingsUpdated,
  onCatalogUpdated,
  onOpenOrdersUpdated,
  onPrintResults,
  onStatusMessage,
}: SettingsAndMenuViewProps) {
  const [form, setForm] = useState<Record<keyof RestaurantSettings, string>>(() =>
    settingsToForm(settings),
  );

  const [staffList, setStaffList] = useState<StaffUser[]>([]);
  const [pinTargetStaffId, setPinTargetStaffId] = useState<number>(2);
  const [newStaffPin, setNewStaffPin] = useState('');

  const [newCategoryName, setNewCategoryName] = useState('');
  const [menuItemName, setMenuItemName] = useState('');
  const [menuItemCatId, setMenuItemCatId] = useState<number>(
    catalog.categories[0]?.id ?? 1,
  );
  const [menuItemShortCode, setMenuItemShortCode] = useState('');
  const [menuItemDineInRs, setMenuItemDineInRs] = useState('100');
  const [menuItemTakeawayRs, setMenuItemTakeawayRs] = useState('110');
  const [menuItemAggRs, setMenuItemAggRs] = useState('120');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [ownerActionModal, setOwnerActionModal] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: (ownerPin: string) => Promise<void>;
  } | null>(null);

  useEffect(() => {
    setForm(settingsToForm(settings));
  }, [settings]);

  useEffect(() => {
    if (catalog.categories.length === 0) {
      setMenuItemCatId(1);
      return;
    }
    setMenuItemCatId((prev) =>
      catalog.categories.some((c) => c.id === prev) ? prev : catalog.categories[0].id,
    );
  }, [catalog.categories]);

  useEffect(() => {
    void window.posApi
      .listStaff()
      .then((list) => {
        setStaffList(list);
        if (list.length > 0) {
          setPinTargetStaffId(list[0].id);
        }
      })
      .catch((err) => {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to load staff users');
      });
  }, []);

  function updateField(key: keyof RestaurantSettings, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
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
    }
  }

  async function handleBackupNow() {
    setErrorBanner(null);
    try {
      const savedPath = await window.posApi.runBackupNow(
        form.backup_dir.trim() || undefined,
        Number(form.backup_retention_days) || 30,
      );
      onStatusMessage(`Backup created: ${savedPath}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Backup failed');
    }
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

    if (!picked?.contentText) return;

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
      description: `Enter Owner PIN to import menu from "${picked.path}".`,
      confirmLabel: 'Import Menu',
      onConfirm: async (ownerPin) => {
        const stats = parsedJson
          ? await window.posApi.importMenuFromJson(parsedJson, ownerPin)
          : await window.posApi.importMenuFromCsv(contentText, ownerPin);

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
              Configure ATPOS HL-300 raw ESC/POS printer, BMP logo, Rs./₹ symbol, and backups.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleTestPrint()}
              className="px-3.5 py-2 rounded-xl border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-xs font-bold text-sky-300 flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" /> Test Print Bill + KOT
            </button>
            <button
              type="button"
              onClick={() => void handleBackupNow()}
              className="px-3.5 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-xs font-bold text-emerald-300 flex items-center gap-1.5"
            >
              <DatabaseBackup className="w-4 h-4" /> Backup Now
            </button>
            <button
              type="button"
              onClick={() =>
                setOwnerActionModal({
                  title: 'Save Restaurant Settings',
                  description: 'Enter Owner PIN to save settings changes.',
                  confirmLabel: 'Save Settings',
                  onConfirm: async (ownerPin) => {
                    const updated = await window.posApi.updateSettings(form, ownerPin);
                    onSettingsUpdated(updated);
                    setOwnerActionModal(null);
                    onStatusMessage('Settings saved');
                  },
                })
              }
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-bold text-slate-950 flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" /> Save Settings
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-slate-300 mb-1">Restaurant Name</label>
            <input
              type="text"
              value={form.restaurant_name}
              onChange={(e) => updateField('restaurant_name', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-300 mb-1">Phone</label>
            <input
              type="text"
              value={form.phone}
              onChange={(e) => updateField('phone', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-300 mb-1">Address</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => updateField('address', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-slate-300 mb-1">GSTIN</label>
            <input
              type="text"
              value={form.gstin}
              onChange={(e) => updateField('gstin', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-300 mb-1">FSSAI License</label>
            <input
              type="text"
              value={form.fssai_license}
              onChange={(e) => updateField('fssai_license', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-300 mb-1">Place of Supply</label>
            <input
              type="text"
              value={form.place_of_supply}
              onChange={(e) => updateField('place_of_supply', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>

          <div>
            <label className="block text-slate-300 mb-1">Windows Printer Name</label>
            <input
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
            <label className="block text-slate-300 mb-1">1-Bit Monochrome BMP Logo Path</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={form.logo_path}
                onChange={(e) => updateField('logo_path', e.target.value)}
                placeholder="C:\RetroPOS\logo.bmp"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
              <button
                type="button"
                onClick={() => void handleBrowseLogo()}
                className="px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-slate-300 mb-1">SQLite Backup Folder</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={form.backup_dir}
                onChange={(e) => updateField('backup_dir', e.target.value)}
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              />
              <button
                type="button"
                onClick={() => void handleBrowseBackupDir()}
                className="px-3 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div>
            <label className="block text-slate-300 mb-1">Backup Retention (Days)</label>
            <input
              type="number"
              min="1"
              value={form.backup_retention_days}
              onChange={(e) => updateField('backup_retention_days', e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
          </div>
        </div>
      </section>

      {/* Menu Importer & CRUD */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Menu Management & 95-Item Importer</h2>
            <p className="text-xs text-slate-400">
              {catalog.categories.length} categories • {catalog.items.length} menu items loaded.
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

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* Add Category */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <h3 className="font-bold text-slate-200">Quick Add Category</h3>
            <div className="flex gap-2">
              <input
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="Category name"
                className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-white"
              />
              <button
                type="button"
                disabled={!newCategoryName.trim()}
                onClick={() =>
                  setOwnerActionModal({
                    title: 'Add / Update Category',
                    description: `Create category "${newCategoryName.trim()}"`,
                    confirmLabel: 'Save Category',
                    onConfirm: async (ownerPin) => {
                      await window.posApi.upsertCategory({
                        name: newCategoryName.trim(),
                        ownerPin,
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

          {/* Add Menu Item */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <h3 className="font-bold text-slate-200">Quick Add Menu Item</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <select
                value={menuItemCatId}
                onChange={(e) => setMenuItemCatId(Number(e.target.value))}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              >
                {catalog.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={menuItemName}
                onChange={(e) => setMenuItemName(e.target.value)}
                placeholder="Item name"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
              <input
                type="text"
                value={menuItemShortCode}
                onChange={(e) => setMenuItemShortCode(e.target.value)}
                placeholder="Short code (e.g. CCF)"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
              <input
                type="number"
                value={menuItemDineInRs}
                onChange={(e) => setMenuItemDineInRs(e.target.value)}
                placeholder="Dine-In Rs."
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
              <input
                type="number"
                value={menuItemTakeawayRs}
                onChange={(e) => setMenuItemTakeawayRs(e.target.value)}
                placeholder="Takeaway Rs."
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
              <input
                type="number"
                value={menuItemAggRs}
                onChange={(e) => setMenuItemAggRs(e.target.value)}
                placeholder="Swiggy/Zomato Rs."
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-white"
              />
            </div>
            <button
              type="button"
              disabled={!menuItemName.trim()}
              onClick={() =>
                setOwnerActionModal({
                  title: 'Add Menu Item',
                  description: `Save "${menuItemName.trim()}" to catalog`,
                  confirmLabel: 'Save Menu Item',
                  onConfirm: async (ownerPin) => {
                    const dineIn = Math.round(Number(menuItemDineInRs) * 100);
                    const takeaway = Math.round(Number(menuItemTakeawayRs) * 100);
                    const agg = Math.round(Number(menuItemAggRs) * 100);
                    await window.posApi.upsertMenuItem({
                      categoryId: menuItemCatId,
                      name: menuItemName.trim(),
                      shortCode: menuItemShortCode.trim() || null,
                      dineInPricePaise: dineIn,
                      takeawayPricePaise: takeaway,
                      swiggyPricePaise: agg,
                      zomatoPricePaise: agg,
                      isAvailable: true,
                      ownerPin,
                    });
                    setMenuItemName('');
                    setMenuItemShortCode('');
                    await onCatalogUpdated();
                    setOwnerActionModal(null);
                    onStatusMessage('Menu item saved');
                  },
                })
              }
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 font-semibold text-white"
            >
              Add Menu Item
            </button>
          </div>
        </div>

        {/* Menu availability quick table */}
        <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2 text-right">Dine-In</th>
                <th className="px-3 py-2 text-right">Takeaway</th>
                <th className="px-3 py-2 text-right">Swiggy/Zomato</th>
                <th className="px-3 py-2 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {catalog.items.slice(0, 120).map((item) => (
                <tr key={item.id}>
                  <td className="px-3 py-2 font-mono text-amber-300">{item.short_code ?? '-'}</td>
                  <td className="px-3 py-2 text-white">{item.name}</td>
                  <td className="px-3 py-2 text-right">
                    {formatCurrency(item.dine_in_price_paise, form.currency_symbol || 'Rs.')}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {formatCurrency(item.takeaway_price_paise, form.currency_symbol || 'Rs.')}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {formatCurrency(item.swiggy_price_paise, form.currency_symbol || 'Rs.')}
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
                          onConfirm: async (ownerPin) => {
                            await window.posApi.toggleMenuItemAvailability(
                              item.id,
                              !item.is_available,
                              ownerPin,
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Staff PINs & Launch-Day Reset */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3 text-xs">
          <h3 className="text-base font-bold text-white">Staff PIN Management</h3>
          <div className="flex flex-wrap gap-2">
            <select
              value={pinTargetStaffId}
              onChange={(e) => setPinTargetStaffId(Number(e.target.value))}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            >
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
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <button
              type="button"
              disabled={!/^\d{4,8}$/.test(newStaffPin)}
              onClick={() =>
                setOwnerActionModal({
                  title: 'Update Staff PIN',
                  description: 'Authorize PIN update with current Owner PIN.',
                  confirmLabel: 'Update PIN',
                  onConfirm: async (ownerPin) => {
                    await window.posApi.updateStaffPin(pinTargetStaffId, newStaffPin, ownerPin);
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
                onConfirm: async (ownerPin) => {
                  await window.posApi.resetTestOrdersForLaunchDay(ownerPin);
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
