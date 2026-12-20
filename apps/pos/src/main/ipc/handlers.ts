import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type { Kot, MenuImportPayload, OrderStatus, OrderWithItems, RestaurantSettings } from '@retro/shared';
import type {
  PrintJobOutcome,
  SaveOpenOrderInputDto,
  SettleOrderInputDto,
  UpsertAddonInputDto,
  UpsertMenuItemInputDto,
  UpsertVariantInputDto,
} from '../../shared/posApi';
import { importMenuFromCsv, importMenuFromJson } from '../db/seed';
import {
  formatCreditNoteEscPos,
  formatCustomerBillEscPos,
  formatDailyZReportEscPos,
  formatKotEscPos,
  LogoRasterCache,
} from '../printing/escposFormatter';
import {
  createDefaultPrintTransport,
  getWindowsPrinterStatus,
  PrintQueue,
} from '../printing/windowsSpooler';
import { updateStaffPin, verifyOwnerPin, verifyPin } from '../services/authService';
import { getBackupStatus, runBackupNow } from '../services/backupService';
import {
  getInventorySummary,
  recordStockMovement,
  upsertInventoryItem,
  type RecordStockMovementInput,
  type UpsertInventoryItemInput,
} from '../services/inventoryService';
import {
  cancelKotItem,
  moveOrMergeTable,
  resetTestOrdersForLaunchDay,
  saveOpenOrder,
  settleOrder,
  voidOrderWithCreditNote,
} from '../services/orderService';
import {
  countRecentOrders,
  getCatalog,
  PHOTO_MIME_BY_EXT,
  getMenuPhotoDataUrl,
  getOpenOrders,
  getOrderById,
  getRestaurantSettings,
  listActiveStaff,
  listRecentOrders,
  lookupCustomerByPhone,
  removeMenuItemPhoto,
  toggleMenuItemAvailability,
  updateRestaurantSettings,
  uploadMenuItemPhoto,
  upsertAddon,
  upsertCategory,
  upsertMenuItem,
  upsertMenuItemVariant,
} from '../services/posQueryService';
import { exportReportCsv, getDailyReport, getMonthlyReport } from '../services/reportService';
import { buildReceiptPdf } from '../services/pdfBuilder';
import { createAppUpdateService, type AppUpdateService } from '../services/updateService';
import { retryOutboxItem } from '../services/whatsappService';

export interface RegisterIpcOptions {
  printQueue?: PrintQueue;
  logoCache?: LogoRasterCache;
  getWindow?: () => BrowserWindow | null;
  defaultBackupDir?: string;
  receiptsDir?: string;
  menuPhotosDir?: string;
  spoolerCacheDir?: string;
  virtualPreview?: boolean;
  triggerWhatsappWorker?: () => void;
  updateService?: AppUpdateService;
}

const REGISTERED_CHANNELS = [
  'auth:verifyPin',
  'auth:verifyOwnerPin',
  'auth:updateStaffPin',
  'staff:list',
  'menu:getCatalog',
  'menu:upsertCategory',
  'menu:upsertMenuItem',
  'menu:upsertVariant',
  'menu:upsertAddon',
  'menu:toggleAvailability',
  'menu:uploadPhoto',
  'menu:removePhoto',
  'menu:getPhotoDataUrl',
  'menu:importJson',
  'menu:importCsv',
  'orders:getOpen',
  'orders:getById',
  'orders:listRecent',
  'orders:countRecent',
  'orders:saveOpen',
  'orders:moveOrMergeTable',
  'orders:cancelKotItem',
  'orders:settle',
  'orders:voidWithCreditNote',
  'orders:resetForLaunchDay',
  'customers:lookupByPhone',
  'settings:get',
  'settings:getOwner',
  'settings:update',
  'inventory:getSummary',
  'inventory:recordMovement',
  'inventory:upsertItem',
  'reports:getDaily',
  'reports:getMonthly',
  'reports:exportCsv',
  'backup:runNow',
  'backup:getStatus',
  'print:proforma',
  'print:reprintBill',
  'print:reprintKot',
  'print:reprintCreditNote',
  'print:dailyZReport',
  'print:getPrinterStatus',
  'print:testPrint',
  'print:retry',
  'whatsapp:retry',
  'dialog:selectFolder',
  'dialog:selectFile',
  'updates:getStatus',
  'updates:check',
  'updates:install',
] as const;

let activePrintQueue: PrintQueue | null = null;

export function unregisterIpcHandlers(): void {
  activePrintQueue?.dispose();
  activePrintQueue = null;
  for (const ch of REGISTERED_CHANNELS) {
    ipcMain.removeHandler(ch);
  }
}

export function registerIpcHandlers(db: Database.Database, options: RegisterIpcOptions = {}): void {
  unregisterIpcHandlers();

  const logoCache = options.logoCache ?? new LogoRasterCache();
  const spoolerCacheDir =
    options.spoolerCacheDir ??
    (options.defaultBackupDir
      ? path.resolve(options.defaultBackupDir, '..', 'spooler')
      : app?.getPath
        ? path.join(app.getPath('userData'), 'spooler')
        : undefined);
  const printQueue = options.printQueue ?? new PrintQueue(createDefaultPrintTransport({ spoolerCacheDir }));
  activePrintQueue = printQueue;
  const updateService = options.updateService ?? createAppUpdateService();
  const getWindow = options.getWindow ?? (() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null);
  const menuPhotosDir =
    options.menuPhotosDir ??
    (options.defaultBackupDir
      ? path.resolve(options.defaultBackupDir, '..', 'menu-photos')
      : path.join(app?.getPath?.('userData') ?? process.cwd(), 'menu-photos'));

  async function enqueueEscPos(
    settings: RestaurantSettings,
    label: string,
    payload: Buffer,
    printerNameOverride?: string,
  ): Promise<PrintJobOutcome> {
    const targetPrinter =
      printerNameOverride?.trim() || settings.printer_name || 'ATPOS HL-300';
    const res = await printQueue.enqueueRaw(targetPrinter, payload);
    return {
      label,
      ok: res.ok,
      timedOut: res.timedOut,
      error: res.error,
      rawBase64: res.ok ? undefined : payload.toString('base64'),
    };
  }

  function emitPrintOutcome(outcome: PrintJobOutcome): void {
    if (outcome.ok) return;
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('print:outcome', outcome);
    }
  }

  function dispatchBackgroundPrintJobs(
    settings: RestaurantSettings,
    jobs: Array<{ label: string; payload: Buffer }>,
  ): void {
    if (jobs.length === 0) return;
    void (async () => {
      for (const job of jobs) {
        try {
          const outcome = await enqueueEscPos(settings, job.label, job.payload);
          emitPrintOutcome(outcome);
        } catch (err) {
          emitPrintOutcome({
            label: job.label,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            rawBase64: job.payload.toString('base64'),
          });
        }
      }
    })();
  }

  function getCachedLogo(settings: RestaurantSettings): Buffer | undefined {
    const maxWidthPx = settings.printer_width_mm === 58 ? 384 : 576;
    return settings.logo_path ? logoCache.getLogoRaster(settings.logo_path, maxWidthPx) : undefined;
  }

  function requireOwnerAuth(ownerPin: string): void {
    const owner = verifyOwnerPin(db, ownerPin ?? '');
    if (!owner) {
      throw new Error('INVALID_OWNER_PIN');
    }
  }

  // Auth & Staff
  ipcMain.handle('auth:verifyPin', (_event, pin: string) => verifyPin(db, pin));
  ipcMain.handle('auth:verifyOwnerPin', (_event, pin: string) => verifyOwnerPin(db, pin));
  ipcMain.handle(
    'auth:updateStaffPin',
    (_event, targetStaffId: number, newPin: string, ownerPin: string) => {
      updateStaffPin(db, targetStaffId, newPin, ownerPin);
    },
  );
  ipcMain.handle('staff:list', (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return listActiveStaff(db);
  });

  // Catalog & Menu CRUD
  ipcMain.handle('menu:getCatalog', () => getCatalog(db));
  ipcMain.handle(
    'menu:upsertCategory',
    (_event, input: { id?: number; name: string; sortOrder?: number; ownerPin: string }) =>
      upsertCategory(db, input),
  );
  ipcMain.handle('menu:upsertMenuItem', (_event, input: UpsertMenuItemInputDto) =>
    upsertMenuItem(db, input),
  );
  ipcMain.handle('menu:upsertVariant', (_event, input: UpsertVariantInputDto) =>
    upsertMenuItemVariant(db, input),
  );
  ipcMain.handle('menu:upsertAddon', (_event, input: UpsertAddonInputDto) =>
    upsertAddon(db, input),
  );
  ipcMain.handle(
    'menu:toggleAvailability',
    (
      _event,
      arg1: number | { menuItemId: number; isAvailable: boolean; staffId?: number; ownerPin?: string },
      isAvailableArg?: boolean,
      authArg?: string | { staffId?: number; ownerPin?: string },
    ) => {
      if (typeof arg1 === 'object' && arg1 !== null) {
        toggleMenuItemAvailability(db, arg1.menuItemId, arg1.isAvailable, {
          staffId: arg1.staffId,
          ownerPin: arg1.ownerPin,
        });
        return;
      }
      const auth =
        typeof authArg === 'string'
          ? { ownerPin: authArg }
          : (authArg ?? {});
      toggleMenuItemAvailability(db, arg1, Boolean(isAvailableArg), auth);
    },
  );
  ipcMain.handle(
    'menu:uploadPhoto',
    (_event, menuItemId: number, sourcePath: string, ownerPin: string) =>
      uploadMenuItemPhoto(db, menuItemId, sourcePath, menuPhotosDir, ownerPin),
  );
  ipcMain.handle('menu:removePhoto', (_event, menuItemId: number, ownerPin: string) =>
    removeMenuItemPhoto(db, menuItemId, menuPhotosDir, ownerPin),
  );
  ipcMain.handle('menu:getPhotoDataUrl', (_event, photoPath: string) =>
    getMenuPhotoDataUrl(photoPath, menuPhotosDir),
  );
  ipcMain.handle(
    'menu:importJson',
    (_event, input: { payload: MenuImportPayload; ownerPin: string }) => {
      const owner = verifyOwnerPin(db, input?.ownerPin ?? '');
      if (!owner) {
        throw new Error('INVALID_OWNER_PIN');
      }
      return importMenuFromJson(db, input.payload, { replaceExisting: true });
    },
  );
  ipcMain.handle(
    'menu:importCsv',
    (_event, input: { csvText: string; ownerPin: string }) => {
      const owner = verifyOwnerPin(db, input?.ownerPin ?? '');
      if (!owner) {
        throw new Error('INVALID_OWNER_PIN');
      }
      return importMenuFromCsv(db, input.csvText);
    },
  );

  // Orders & Printing
  ipcMain.handle('orders:getOpen', () => getOpenOrders(db));
  ipcMain.handle('orders:getById', (_event, orderId: number) => getOrderById(db, orderId));
  ipcMain.handle(
    'orders:listRecent',
    (_event, opts?: { businessDate?: string; query?: string; status?: OrderStatus; limit?: number }) =>
      listRecentOrders(db, opts),
  );
  ipcMain.handle(
    'orders:countRecent',
    (_event, opts?: { businessDate?: string; query?: string; status?: OrderStatus }) =>
      countRecentOrders(db, opts),
  );

  ipcMain.handle('orders:saveOpen', async (_event, input: SaveOpenOrderInputDto) => {
    const beforeMaxKotId = input.orderId
      ? ((
          db.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM kots WHERE order_id = ?`).get(input.orderId) as {
            maxId: number;
          }
        ).maxId ?? 0)
      : 0;

    const order = saveOpenOrder(db, input);
    const settings = getRestaurantSettings(db);
    const newKots = db
      .prepare(`SELECT * FROM kots WHERE order_id = ? AND id > ? ORDER BY id ASC`)
      .all(order.id, beforeMaxKotId) as Kot[];

    dispatchBackgroundPrintJobs(
      settings,
      newKots.map((kot) => ({
        label: `KOT #${kot.kot_number_daily}`,
        payload: formatKotEscPos(kot, order, settings),
      })),
    );

    return { order, printResults: [] };
  });

  ipcMain.handle(
    'orders:moveOrMergeTable',
    (_event, fromOrderId: number, targetTableNumber: string, staffId: number) =>
      moveOrMergeTable(db, fromOrderId, targetTableNumber, staffId),
  );

  ipcMain.handle(
    'orders:cancelKotItem',
    async (
      _event,
      orderId: number,
      orderItemId: number,
      newQty: number,
      reason: string,
      ownerPin: string,
    ) => {
      const { order, cancelKot } = cancelKotItem(db, orderId, orderItemId, newQty, reason, ownerPin);
      const settings = getRestaurantSettings(db);
      const buf = formatKotEscPos(cancelKot, order, settings);
      dispatchBackgroundPrintJobs(settings, [
        { label: `CANCEL KOT #${cancelKot.kot_number_daily}`, payload: buf },
      ]);
      return { order, cancelKot, printResults: [] };
    },
  );

  ipcMain.handle('orders:settle', async (_event, input: SettleOrderInputDto) => {
    const beforeMaxKotId = input.orderId
      ? ((
          db.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM kots WHERE order_id = ?`).get(input.orderId) as {
            maxId: number;
          }
        ).maxId ?? 0)
      : 0;

    const result = settleOrder(db, input);
    const settings = getRestaurantSettings(db);
    const logoRaster = getCachedLogo(settings);

    const receiptsDir =
      options.receiptsDir ??
      (options.defaultBackupDir
        ? path.resolve(options.defaultBackupDir, '..', 'receipts')
        : path.join(app?.getPath?.('userData') ?? process.cwd(), 'receipts'));

    const newKots = result.kots.filter((k) => k.id > beforeMaxKotId);
    const printJobs: Array<{ label: string; payload: Buffer }> = [
      ...newKots.map((kot) => ({
        label: `KOT #${kot.kot_number_daily}`,
        payload: formatKotEscPos(kot, result.order, settings),
      })),
      {
        label: `Bill ${result.order.invoice_number ?? result.order.id}`,
        payload: formatCustomerBillEscPos(result.order, settings, { logoRaster }),
      },
    ];
    dispatchBackgroundPrintJobs(settings, printJobs);

    if (result.outboxItem) {
      const outboxId = result.outboxItem.id;
      void (async () => {
        try {
          const pdfPath = await buildReceiptPdf(result, settings, receiptsDir);
          db.prepare(`UPDATE whatsapp_outbox SET pdf_path = ? WHERE id = ?`).run(
            pdfPath,
            outboxId,
          );
        } catch (err) {
          console.error('[POS] Receipt PDF generation failed (worker will retry):', err);
        }
        options.triggerWhatsappWorker?.();
      })();
    }

    return { result, printResults: [] };
  });

  ipcMain.handle(
    'orders:voidWithCreditNote',
    async (_event, orderId: number, reason: string, restoreStock: boolean, ownerPin: string) => {
      const { order, creditNote } = voidOrderWithCreditNote(db, orderId, reason, restoreStock, ownerPin);
      const settings = getRestaurantSettings(db);
      const cnBuf = formatCreditNoteEscPos(creditNote, order, settings);
      dispatchBackgroundPrintJobs(settings, [
        { label: `Credit Note ${creditNote.credit_note_number}`, payload: cnBuf },
      ]);
      return { order, creditNote, printResults: [] };
    },
  );

  ipcMain.handle('orders:resetForLaunchDay', (_event, ownerPin: string) => {
    resetTestOrdersForLaunchDay(db, ownerPin);
  });

  // Customers & Settings
  ipcMain.handle('customers:lookupByPhone', (_event, phone: string) =>
    lookupCustomerByPhone(db, phone),
  );
  ipcMain.handle('settings:get', () => ({
    ...getRestaurantSettings(db),
    relay_secret: '',
  }));
  ipcMain.handle('settings:getOwner', (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return getRestaurantSettings(db);
  });
  ipcMain.handle(
    'settings:update',
    (_event, patch: Partial<Record<keyof RestaurantSettings, string>>, ownerPin: string) => {
      const updated = updateRestaurantSettings(db, patch, ownerPin);
      logoCache.clear();
      return {
        ...updated,
        relay_secret: '',
      };
    },
  );

  // Inventory
  ipcMain.handle('inventory:getSummary', (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return getInventorySummary(db);
  });
  ipcMain.handle('inventory:recordMovement', (_event, input: RecordStockMovementInput) =>
    recordStockMovement(db, input),
  );
  ipcMain.handle('inventory:upsertItem', (_event, input: UpsertInventoryItemInput) =>
    upsertInventoryItem(db, input),
  );

  // Reports & Backup
  ipcMain.handle('reports:getDaily', (_event, businessDate: string, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return getDailyReport(db, businessDate);
  });
  ipcMain.handle('reports:getMonthly', (_event, yearMonth: string, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return getMonthlyReport(db, yearMonth);
  });
  ipcMain.handle(
    'reports:exportCsv',
    async (
      _event,
      periodType: 'DAILY' | 'MONTHLY',
      periodValue: string,
      ownerPin: string,
      saveWithDialog = true,
    ) => {
      requireOwnerAuth(ownerPin);
      const report =
        periodType === 'DAILY'
          ? getDailyReport(db, periodValue)
          : getMonthlyReport(db, periodValue);
      const settings = getRestaurantSettings(db);
      const csv = exportReportCsv(report, settings.currency_symbol);

      if (!saveWithDialog) {
        return { csv };
      }

      const win = getWindow();
      const saveOpts = {
        title: 'Export Sales & GST Report CSV',
        defaultPath: `retro-pos-${periodType.toLowerCase()}-${periodValue}.csv`,
        filters: [{ name: 'CSV Files', extensions: ['csv'] }],
      };
      const res = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts);
      if (res.canceled || !res.filePath) {
        return { csv };
      }

      fs.writeFileSync(res.filePath, `\uFEFF${csv}`, 'utf8');
      return { csv, savedPath: res.filePath };
    },
  );

  ipcMain.handle(
    'backup:runNow',
    async (_event, ownerPin: string, backupDir?: string, retentionDays?: number) => {
      requireOwnerAuth(ownerPin);
      const settings = getRestaurantSettings(db);
      const requestedDir = backupDir !== undefined ? backupDir.trim() : settings.backup_dir.trim();
      const targetDir = requestedDir || options.defaultBackupDir || '';
      const retention = retentionDays ?? settings.backup_retention_days;
      return runBackupNow(db, targetDir, retention);
    },
  );
  ipcMain.handle('backup:getStatus', (_event, ownerPin: string, backupDir?: string) => {
    requireOwnerAuth(ownerPin);
    const settings = getRestaurantSettings(db);
    const requestedDir = backupDir !== undefined ? backupDir.trim() : settings.backup_dir.trim();
    const targetDir = requestedDir || options.defaultBackupDir || '';
    return getBackupStatus(targetDir);
  });

  // Printing utilities
  ipcMain.handle('print:proforma', async (_event, orderId: number) => {
    const order = getOrderById(db, orderId);
    if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    const settings = getRestaurantSettings(db);
    const buf = formatCustomerBillEscPos(order, settings, {
      isProforma: true,
      logoRaster: getCachedLogo(settings),
    });
    return [await enqueueEscPos(settings, `Proforma #${order.id}`, buf)];
  });

  ipcMain.handle('print:reprintBill', async (_event, orderId: number) => {
    const order = getOrderById(db, orderId);
    if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    if ((order.status !== 'SETTLED' && order.status !== 'VOIDED') || !order.invoice_number) {
      throw new Error('ORDER_NOT_INVOICED');
    }
    const settings = getRestaurantSettings(db);
    const buf = formatCustomerBillEscPos(order, settings, {
      isDuplicate: true,
      logoRaster: getCachedLogo(settings),
    });
    return [await enqueueEscPos(settings, `Duplicate Bill ${order.invoice_number}`, buf)];
  });

  ipcMain.handle('print:reprintKot', async (_event, orderId: number, kotId: number) => {
    const order = getOrderById(db, orderId);
    if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    const kot = db.prepare(`SELECT * FROM kots WHERE id = ? AND order_id = ?`).get(kotId, orderId) as
      | Kot
      | undefined;
    if (!kot) throw new Error(`KOT_NOT_FOUND: ${kotId}`);
    const settings = getRestaurantSettings(db);
    const buf = formatKotEscPos(kot, order, settings, { isDuplicate: true });
    return [await enqueueEscPos(settings, `Duplicate KOT #${kot.kot_number_daily}`, buf)];
  });

  ipcMain.handle('print:reprintCreditNote', async (_event, orderId: number) => {
    const order = getOrderById(db, orderId);
    if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    const cnRow = db
      .prepare(`SELECT * FROM credit_notes WHERE original_order_id = ?`)
      .get(orderId) as (Omit<import('@retro/shared').CreditNote, 'restore_stock'> & { restore_stock: number }) | undefined;
    if (!cnRow) throw new Error(`CREDIT_NOTE_NOT_FOUND: ${orderId}`);
    const settings = getRestaurantSettings(db);
    const buf = formatCreditNoteEscPos(
      { ...cnRow, restore_stock: cnRow.restore_stock === 1 },
      order,
      settings,
      { isDuplicate: true },
    );
    return [await enqueueEscPos(settings, `Credit Note ${cnRow.credit_note_number}`, buf)];
  });

  ipcMain.handle('print:dailyZReport', async (_event, businessDate: string, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    const report = getDailyReport(db, businessDate);
    const settings = getRestaurantSettings(db);
    const buf = formatDailyZReportEscPos(report, settings);
    return [await enqueueEscPos(settings, `Z-Report ${businessDate}`, buf)];
  });

  ipcMain.handle('print:getPrinterStatus', async (_event, printerName?: string) => {
    const settings = getRestaurantSettings(db);
    const targetName = (printerName ?? settings.printer_name).trim() || 'ATPOS HL-300';
    return getWindowsPrinterStatus(targetName, { virtualPreview: options.virtualPreview });
  });

  ipcMain.handle(
    'print:testPrint',
    async (
      _event,
      printerNameOrOverrides?:
        | string
        | { printerName?: string; currencySymbol?: string; logoPath?: string },
    ) => {
      const savedSettings = getRestaurantSettings(db);
      const overrides =
        typeof printerNameOrOverrides === 'string'
          ? { printerName: printerNameOrOverrides }
          : (printerNameOrOverrides ?? {});
      const settings: RestaurantSettings = {
        ...savedSettings,
        currency_symbol:
          overrides.currencySymbol === '₹' || overrides.currencySymbol === 'Rs.'
            ? overrides.currencySymbol
            : savedSettings.currency_symbol,
        logo_path:
          typeof overrides.logoPath === 'string'
            ? overrides.logoPath.trim()
            : savedSettings.logo_path,
      };
      const printerName = overrides.printerName;
      const nowIso = new Date().toISOString();
    const sampleOrder: OrderWithItems = {
      id: 0,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      external_aggregator_id: null,
      status: 'SETTLED',
      gst_liability: 'RESTAURANT_5PCT',
      business_date: nowIso.slice(0, 10),
      daily_token: 1,
      invoice_number: `${settings.invoice_prefix || 'RC'}/TEST/0001`,
      fy_code: '26-27',
      customer_id: null,
      subtotal_paise: 24000,
      packaging_paise: 0,
      discount_paise: 0,
      discount_approved_by_staff_id: null,
      taxable_paise: 22857,
      cgst_paise: 571,
      sgst_paise: 572,
      round_off_paise: 0,
      total_paise: 24000,
      created_by_staff_id: 1,
      settled_by_staff_id: 1,
      created_at: nowIso,
      settled_at: nowIso,
      items: [
        {
          id: 1,
          order_id: 0,
          menu_item_id: 1,
          variant_id: null,
          item_name_snapshot: 'Club Sandwich (Non-Veg)',
          qty: 1,
          base_unit_price_paise: 18000,
          addons_unit_total_paise: 0,
          unit_price_paise: 18000,
          discount_paise: 0,
          line_total_paise: 18000,
          kot_printed_qty: 1,
          notes: 'Extra Crispy',
          addons: [],
        },
        {
          id: 2,
          order_id: 0,
          menu_item_id: 2,
          variant_id: null,
          item_name_snapshot: 'Tea',
          qty: 1,
          base_unit_price_paise: 6000,
          addons_unit_total_paise: 0,
          unit_price_paise: 6000,
          discount_paise: 0,
          line_total_paise: 6000,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
      ],
      payments: [
        {
          id: 1,
          order_id: 0,
          method: 'CASH',
          amount_paise: 24000,
          cash_tendered_paise: 24000,
          reference: null,
          created_at: nowIso,
        },
      ],
      customer: null,
    };

    const sampleKot: Kot = {
      id: 0,
      order_id: 0,
      kot_number_daily: 1,
      business_date: nowIso.slice(0, 10),
      kot_type: 'ORDER',
      cancel_reason: null,
      approved_by_staff_id: null,
      items_json: JSON.stringify([
        {
          orderItemId: 1,
          menuItemId: 1,
          variantId: null,
          itemNameSnapshot: 'Club Sandwich (Non-Veg)',
          qty: 1,
          notes: 'Extra Crispy',
          addons: [],
        },
        {
          orderItemId: 2,
          menuItemId: 2,
          variantId: null,
          itemNameSnapshot: 'Tea',
          qty: 1,
          notes: null,
          addons: [],
        },
      ]),
      printed_at: nowIso,
    };

    const billBuf = formatCustomerBillEscPos(sampleOrder, settings, {
      isTest: true,
      logoRaster: getCachedLogo(settings),
    });
    const kotBuf = formatKotEscPos(sampleKot, sampleOrder, settings, { isTest: true });

    const billOutcome = await enqueueEscPos(settings, 'Test Bill', billBuf, printerName);
    const kotOutcome = await enqueueEscPos(settings, 'Test KOT', kotBuf, printerName);
    return [billOutcome, kotOutcome];
  },
  );

  ipcMain.handle('print:retry', async (_event, rawBase64: string, label: string) => {
    const settings = getRestaurantSettings(db);
    const buf = Buffer.from(rawBase64, 'base64');
    return enqueueEscPos(settings, label, buf);
  });

  ipcMain.handle('whatsapp:retry', (_event, outboxId: number) => {
    const updated = retryOutboxItem(db, outboxId);
    options.triggerWhatsappWorker?.();
    return updated;
  });

  // Native Electron File/Folder Pickers
  ipcMain.handle('dialog:selectFolder', async (_event, defaultPath?: string) => {
    const win = getWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: defaultPath || undefined,
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return null;
    }
    return res.filePaths[0];
  });

  ipcMain.handle(
    'dialog:selectFile',
    async (_event, filters?: Array<{ name: string; extensions: string[] }>) => {
      const win = getWindow();
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters,
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) {
        return null;
      }
      const selectedPath = res.filePaths[0];
      const lower = selectedPath.toLowerCase();
      let contentText: string | undefined;
      let imageDataUrl: string | undefined;
      if (lower.endsWith('.json') || lower.endsWith('.csv') || lower.endsWith('.txt')) {
        contentText = fs.readFileSync(selectedPath, 'utf8');
      } else {
        const mime = PHOTO_MIME_BY_EXT[path.extname(lower)];
        if (mime) {
          const stat = fs.statSync(selectedPath);
          if (stat.isFile() && stat.size <= 15 * 1024 * 1024) {
            imageDataUrl = `data:${mime};base64,${fs.readFileSync(selectedPath).toString('base64')}`;
          }
        }
      }
      return { path: selectedPath, contentText, imageDataUrl };
    },
  );

  ipcMain.handle('updates:getStatus', (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return updateService.getStatus();
  });

  ipcMain.handle('updates:check', async (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return updateService.checkNow();
  });

  ipcMain.handle('updates:install', (_event, ownerPin: string) => {
    requireOwnerAuth(ownerPin);
    return updateService.installNow();
  });
}
