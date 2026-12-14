import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type {
  Addon,
  CreditNote,
  InventoryUnit,
  Kot,
  MenuImportPayload,
  OrderStatus,
  OrderWithItems,
  PaymentMethod,
  RestaurantSettings,
  TrackingMode,
  WhatsappOutboxItem,
} from '@retro/shared';
import type { PrintJobOutcome } from '../../pos/src/shared/posApi';
import { importMenuFromCsv, importMenuFromJson } from '../../pos/src/main/db/seed';
import {
  formatCreditNoteEscPos,
  formatCustomerBillEscPos,
  formatDailyZReportEscPos,
  formatKotEscPos,
  LogoRasterCache,
} from '../../pos/src/main/printing/escposFormatter';
import {
  getWindowsPrinterStatus,
  PrintQueue,
  stripEscPosToReadableText,
} from '../../pos/src/main/printing/windowsSpooler';
import { updateStaffPin, verifyOwnerPin, verifyPin } from '../../pos/src/main/services/authService';
import { getBackupStatus, runBackupNow } from '../../pos/src/main/services/backupService';
import {
  getInventorySummary,
  recordStockMovement,
  upsertInventoryItem,
} from '../../pos/src/main/services/inventoryService';
import {
  cancelKotItem,
  moveOrMergeTable,
  resetTestOrdersForLaunchDay,
  saveOpenOrder,
  settleOrder,
  voidOrderWithCreditNote,
} from '../../pos/src/main/services/orderService';
import { buildReceiptPdf } from '../../pos/src/main/services/pdfBuilder';
import {
  getCatalog,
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
} from '../../pos/src/main/services/posQueryService';
import { exportReportCsv, getDailyReport, getMonthlyReport } from '../../pos/src/main/services/reportService';
import { processOutboxOnce, retryOutboxItem } from '../../pos/src/main/services/whatsappService';
import type { McpToolDefinition } from './stdioServer';

export interface PosRuntimeContext {
  db: Database.Database;
  defaultBackupDir: string;
  receiptsDir: string;
  menuPhotosDir: string;
  logoCache: LogoRasterCache;
  printQueue: PrintQueue;
  virtualPreview?: boolean;
}

export interface McpPrintResult extends PrintJobOutcome {
  printed: boolean;
  previewText?: string;
}

function asString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string') {
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a string.`);
  }
  return v;
}

function asOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') {
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a string.`);
  }
  return v;
}

function asNumber(args: Record<string, unknown>, key: string): number {
  const v = args[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a finite number.`);
  }
  return v;
}

function asOptionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a finite number.`);
  }
  return v;
}

function asBoolean(args: Record<string, unknown>, key: string, defaultVal?: boolean): boolean {
  const v = args[key];
  if (v === undefined || v === null) {
    if (defaultVal !== undefined) return defaultVal;
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a boolean.`);
  }
  if (typeof v !== 'boolean') {
    throw new Error(`INVALID_ARGUMENT: "${key}" must be a boolean.`);
  }
  return v;
}

function requireOwnerAuth(db: Database.Database, ownerPin: unknown): string {
  const pin = typeof ownerPin === 'string' ? ownerPin : '';
  const owner = verifyOwnerPin(db, pin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  return pin;
}

async function emitPrintOutput(
  ctx: PosRuntimeContext,
  settings: RestaurantSettings,
  label: string,
  payload: Buffer,
  shouldPrint: boolean,
): Promise<McpPrintResult> {
  if (!shouldPrint) {
    return {
      label,
      ok: true,
      printed: false,
      previewText: stripEscPosToReadableText(payload).trim(),
    };
  }
  const outcome = await ctx.printQueue.enqueueRaw(settings.printer_name || 'ATPOS HL-300', payload);
  return {
    label,
    ok: outcome.ok,
    printed: outcome.ok,
    timedOut: outcome.timedOut,
    error: outcome.error,
    rawBase64: outcome.ok ? undefined : payload.toString('base64'),
    previewText: outcome.ok ? undefined : stripEscPosToReadableText(payload).trim(),
  };
}

function resolveBackupDir(ctx: PosRuntimeContext, settings: RestaurantSettings, explicitDir?: string): string {
  const requested = explicitDir !== undefined ? explicitDir.trim() : settings.backup_dir.trim();
  return requested || ctx.defaultBackupDir;
}

function buildTestPrintSamples(settings: RestaurantSettings): { order: OrderWithItems; kot: Kot } {
  const nowIso = new Date().toISOString();
  const order: OrderWithItems = {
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
        item_name_snapshot: 'Classic French Fries',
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

  const kot: Kot = {
    id: 0,
    order_id: 0,
    kot_number_daily: 1,
    business_date: nowIso.slice(0, 10),
    kot_type: 'ORDER',
    cancel_reason: null,
    approved_by_staff_id: null,
    items_json: JSON.stringify(
      order.items.map((item) => ({
        orderItemId: item.id,
        menuItemId: item.menu_item_id,
        variantId: item.variant_id,
        itemNameSnapshot: item.item_name_snapshot,
        qty: item.qty,
        notes: item.notes,
        addons: item.addons,
      })),
    ),
    printed_at: nowIso,
  };

  return { order, kot };
}

/** Builds all MCP tools covering Counter Billing, Settings (all 5 tabs), Inventory, Reports, Backups, Printing & WhatsApp. */
export function createPosTools(ctx: PosRuntimeContext): McpToolDefinition[] {
  const { db } = ctx;
  const cachedLogo = (settings: RestaurantSettings) =>
    settings.logo_path ? ctx.logoCache.getLogoRaster(settings.logo_path) : undefined;

  return [
    // ── 1. Auth & Staff PINs (Settings Tab 5) ─────────────────────────────────
    {
      name: 'pos_verify_pin',
      description: 'Verify a 4-8 digit staff PIN (Cashier or Owner) and return the active staff session.',
      inputSchema: {
        type: 'object',
        properties: { pin: { type: 'string', description: '4-8 digit staff PIN' } },
        required: ['pin'],
      },
      handler: (args) => {
        const session = verifyPin(db, asString(args, 'pin'));
        if (!session) throw new Error('INVALID_PIN');
        return session;
      },
    },
    {
      name: 'pos_list_staff',
      description: 'List active staff accounts (id, name, role). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: { ownerPin: { type: 'string', description: 'Owner PIN' } },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return { staff: listActiveStaff(db) };
      },
    },
    {
      name: 'pos_update_staff_pin',
      description: 'Update a Cashier or Owner PIN from Settings -> Staff PINs. Requires current Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          targetStaffId: { type: 'number', description: 'Staff user ID to update' },
          newPin: { type: 'string', description: 'New 4-8 digit numeric PIN' },
          ownerPin: { type: 'string', description: 'Current Owner PIN' },
        },
        required: ['targetStaffId', 'newPin', 'ownerPin'],
      },
      handler: (args) => {
        updateStaffPin(
          db,
          asNumber(args, 'targetStaffId'),
          asString(args, 'newPin'),
          requireOwnerAuth(db, args.ownerPin),
        );
        return { updated: true, targetStaffId: args.targetStaffId };
      },
    },

    // ── 2. Settings Tabs 1, 3, 4 (Café, GST, Printer, Logo, Backups, WhatsApp) ─
    {
      name: 'pos_get_settings',
      description: 'Read public POS Café, GST, Printer, Backup, and WhatsApp settings (relay_secret masked).',
      inputSchema: { type: 'object', properties: {} },
      handler: () => ({ ...getRestaurantSettings(db), relay_secret: '' }),
    },
    {
      name: 'pos_get_owner_settings',
      description: 'Read full Owner Settings including relay_secret and local paths. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: { ownerPin: { type: 'string', description: 'Owner PIN' } },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return getRestaurantSettings(db);
      },
    },
    {
      name: 'pos_update_settings',
      description:
        'Update any Settings page fields (Café & GST, Printer & Logo, Backups & WhatsApp Relay). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: { type: 'string', description: 'Owner PIN' },
          patch: {
            type: 'object',
            description: 'Key/value patch matching RestaurantSettings fields (all values stored as strings)',
            properties: {
              restaurant_name: { type: 'string' },
              address: { type: 'string' },
              phone: { type: 'string' },
              gstin: { type: 'string' },
              fssai_license: { type: 'string' },
              sac_code: { type: 'string' },
              place_of_supply: { type: 'string' },
              invoice_prefix: { type: 'string' },
              credit_note_prefix: { type: 'string' },
              aggregator_prefix: { type: 'string' },
              business_day_cutoff_hour: { type: 'string' },
              printer_name: { type: 'string' },
              currency_symbol: { type: 'string' },
              logo_path: { type: 'string' },
              backup_dir: { type: 'string' },
              backup_retention_days: { type: 'string' },
              relay_url: { type: 'string' },
              relay_secret: { type: 'string' },
              whatsapp_template_name: { type: 'string' },
            },
          },
        },
        required: ['ownerPin', 'patch'],
      },
      handler: (args) => {
        const pin = requireOwnerAuth(db, args.ownerPin);
        const rawPatch = args.patch;
        if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
          throw new Error('INVALID_ARGUMENT: "patch" must be an object.');
        }
        const patch: Partial<Record<keyof RestaurantSettings, string>> = {};
        for (const [k, v] of Object.entries(rawPatch as Record<string, unknown>)) {
          if (v !== undefined && v !== null) {
            patch[k as keyof RestaurantSettings] = String(v);
          }
        }
        const updated = updateRestaurantSettings(db, patch, pin);
        ctx.logoCache.clear();
        return { ...updated, relay_secret: '' };
      },
    },
    {
      name: 'pos_run_backup_now',
      description: 'Run an atomic SQLite backup snapshot and prune older backups. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: { type: 'string' },
          backupDir: { type: 'string', description: 'Optional override backup folder path' },
          retentionDays: { type: 'number', description: 'Optional retention file count' },
        },
        required: ['ownerPin'],
      },
      handler: async (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const settings = getRestaurantSettings(db);
        const targetDir = resolveBackupDir(ctx, settings, asOptionalString(args, 'backupDir'));
        const retention = asOptionalNumber(args, 'retentionDays') ?? settings.backup_retention_days;
        const backupPath = await runBackupNow(db, targetDir, retention);
        return { backupPath, backupDir: targetDir, retentionDays: retention };
      },
    },
    {
      name: 'pos_get_backup_status',
      description: 'Inspect backup folder, latest backup timestamp, and file list. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: { type: 'string' },
          backupDir: { type: 'string' },
        },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const settings = getRestaurantSettings(db);
        return getBackupStatus(resolveBackupDir(ctx, settings, asOptionalString(args, 'backupDir')));
      },
    },
    {
      name: 'pos_list_whatsapp_outbox',
      description: 'List WhatsApp receipt outbox items (PENDING, PROCESSING, SENT, FAILED, SKIPPED). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: { type: 'string' },
          status: {
            type: 'string',
            enum: ['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED'],
          },
          limit: { type: 'number' },
        },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const status = asOptionalString(args, 'status');
        const limit = Math.max(1, Math.min(200, Math.round(asOptionalNumber(args, 'limit') ?? 50)));
        const rows = status
          ? (db
              .prepare(
                `SELECT * FROM whatsapp_outbox WHERE status = ? ORDER BY id DESC LIMIT ?`,
              )
              .all(status, limit) as WhatsappOutboxItem[])
          : (db
              .prepare(`SELECT * FROM whatsapp_outbox ORDER BY id DESC LIMIT ?`)
              .all(limit) as WhatsappOutboxItem[]);
        return { items: rows };
      },
    },
    {
      name: 'pos_retry_whatsapp',
      description: 'Re-queue a WhatsApp receipt outbox item and optionally attempt immediate delivery via relay.',
      inputSchema: {
        type: 'object',
        properties: {
          outboxId: { type: 'number' },
          deliverNow: { type: 'boolean', description: 'Attempt immediate HTTP send if relay_url is configured' },
        },
        required: ['outboxId'],
      },
      handler: async (args) => {
        const item = retryOutboxItem(db, asNumber(args, 'outboxId'));
        let deliveredCount = 0;
        if (asBoolean(args, 'deliverNow', false)) {
          deliveredCount = await processOutboxOnce(db, getRestaurantSettings(db), ctx.receiptsDir);
        }
        return { item, deliveredCount };
      },
    },

    // ── 3. Catalog, Menu CRUD, Photos & Importers (Settings Tab 2) ────────────
    {
      name: 'pos_get_catalog',
      description: 'Get full menu categories, menu items (with variants, add-on links, availability), and add-ons.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => getCatalog(db),
    },
    {
      name: 'pos_upsert_category',
      description: 'Create or update a menu category. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' },
          sortOrder: { type: 'number' },
          ownerPin: { type: 'string' },
        },
        required: ['name', 'ownerPin'],
      },
      handler: (args) =>
        upsertCategory(db, {
          id: asOptionalNumber(args, 'id'),
          name: asString(args, 'name'),
          sortOrder: asOptionalNumber(args, 'sortOrder'),
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        }),
    },
    {
      name: 'pos_upsert_menu_item',
      description:
        'Create or update a menu item (prices in integer paise, Veg/Non-Veg, stock link, linked add-ons). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          categoryId: { type: 'number' },
          name: { type: 'string' },
          shortCode: { type: ['string', 'null'] },
          dineInPricePaise: { type: 'number' },
          takeawayPricePaise: { type: ['number', 'null'] },
          swiggyPricePaise: { type: ['number', 'null'] },
          zomatoPricePaise: { type: ['number', 'null'] },
          hasVariants: { type: 'boolean' },
          isVeg: { type: 'boolean' },
          isAvailable: { type: 'boolean' },
          stockItemId: { type: ['number', 'null'] },
          addonIds: { type: 'array', items: { type: 'number' } },
          sortOrder: { type: 'number' },
          ownerPin: { type: 'string' },
        },
        required: ['categoryId', 'name', 'dineInPricePaise', 'ownerPin'],
      },
      handler: (args) => {
        const dineIn = asNumber(args, 'dineInPricePaise');
        const takeaway = asOptionalNumber(args, 'takeawayPricePaise') ?? dineIn;
        const swiggy = asOptionalNumber(args, 'swiggyPricePaise') ?? takeaway;
        const zomato = asOptionalNumber(args, 'zomatoPricePaise') ?? swiggy;
        return upsertMenuItem(db, {
          id: asOptionalNumber(args, 'id'),
          categoryId: asNumber(args, 'categoryId'),
          name: asString(args, 'name'),
          shortCode: (args.shortCode as string | null | undefined) ?? undefined,
          dineInPricePaise: dineIn,
          takeawayPricePaise: takeaway,
          swiggyPricePaise: swiggy,
          zomatoPricePaise: zomato,
          isVeg: typeof args.isVeg === 'boolean' ? args.isVeg : undefined,
          isAvailable: asBoolean(args, 'isAvailable', true),
          stockItemId: (args.stockItemId as number | null | undefined) ?? undefined,
          addonIds: Array.isArray(args.addonIds) ? (args.addonIds as number[]) : undefined,
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        });
      },
    },
    {
      name: 'pos_upsert_menu_variant',
      description: 'Create or update a variant (Small, Large, etc.) for a menu item. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          menuItemId: { type: 'number' },
          name: { type: 'string' },
          dineInPricePaise: { type: 'number' },
          takeawayPricePaise: { type: 'number' },
          swiggyPricePaise: { type: 'number' },
          zomatoPricePaise: { type: 'number' },
          stockItemId: { type: ['number', 'null'] },
          isActive: { type: 'boolean' },
          ownerPin: { type: 'string' },
        },
        required: ['menuItemId', 'name', 'dineInPricePaise', 'ownerPin'],
      },
      handler: (args) =>
        upsertMenuItemVariant(db, {
          id: asOptionalNumber(args, 'id'),
          menuItemId: asNumber(args, 'menuItemId'),
          name: asString(args, 'name'),
          dineInPricePaise: asNumber(args, 'dineInPricePaise'),
          takeawayPricePaise: asOptionalNumber(args, 'takeawayPricePaise'),
          swiggyPricePaise: asOptionalNumber(args, 'swiggyPricePaise'),
          zomatoPricePaise: asOptionalNumber(args, 'zomatoPricePaise'),
          stockItemId: (args.stockItemId as number | null | undefined) ?? undefined,
          isActive: typeof args.isActive === 'boolean' ? args.isActive : undefined,
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        }),
    },
    {
      name: 'pos_upsert_addon',
      description: 'Create or update a paid add-on in the menu catalog. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' },
          pricePaise: { type: 'number' },
          stockItemId: { type: ['number', 'null'] },
          isGlobal: { type: 'boolean' },
          isActive: { type: 'boolean' },
          ownerPin: { type: 'string' },
        },
        required: ['name', 'pricePaise', 'isGlobal', 'ownerPin'],
      },
      handler: (args): Addon =>
        upsertAddon(db, {
          id: asOptionalNumber(args, 'id'),
          name: asString(args, 'name'),
          pricePaise: asNumber(args, 'pricePaise'),
          stockItemId: (args.stockItemId as number | null | undefined) ?? undefined,
          isGlobal: asBoolean(args, 'isGlobal'),
          isActive: typeof args.isActive === 'boolean' ? args.isActive : undefined,
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        }),
    },
    {
      name: 'pos_toggle_menu_availability',
      description: 'Mark a menu item In Stock (true) or Sold Out (false). Accepts Cashier staffId or Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          menuItemId: { type: 'number' },
          isAvailable: { type: 'boolean' },
          staffId: { type: 'number' },
          ownerPin: { type: 'string' },
        },
        required: ['menuItemId', 'isAvailable'],
      },
      handler: (args) => {
        toggleMenuItemAvailability(db, asNumber(args, 'menuItemId'), asBoolean(args, 'isAvailable'), {
          staffId: asOptionalNumber(args, 'staffId'),
          ownerPin: asOptionalString(args, 'ownerPin'),
        });
        return {
          updated: true,
          menuItemId: args.menuItemId,
          isAvailable: args.isAvailable,
        };
      },
    },
    {
      name: 'pos_upload_menu_photo',
      description: 'Set/replace a menu item photo from a local file path or base64 data URL. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          menuItemId: { type: 'number' },
          sourcePathOrDataUrl: { type: 'string', description: 'Local image file path or data:image/...;base64,...' },
          ownerPin: { type: 'string' },
        },
        required: ['menuItemId', 'sourcePathOrDataUrl', 'ownerPin'],
      },
      handler: (args) =>
        uploadMenuItemPhoto(
          db,
          asNumber(args, 'menuItemId'),
          asString(args, 'sourcePathOrDataUrl'),
          ctx.menuPhotosDir,
          requireOwnerAuth(db, args.ownerPin),
        ),
    },
    {
      name: 'pos_remove_menu_photo',
      description: 'Remove a menu item photo from disk and DB. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          menuItemId: { type: 'number' },
          ownerPin: { type: 'string' },
        },
        required: ['menuItemId', 'ownerPin'],
      },
      handler: (args) =>
        removeMenuItemPhoto(
          db,
          asNumber(args, 'menuItemId'),
          ctx.menuPhotosDir,
          requireOwnerAuth(db, args.ownerPin),
        ),
    },
    {
      name: 'pos_get_menu_photo',
      description: 'Read a stored retro-media://menu-photos/... image as a base64 data URL.',
      inputSchema: {
        type: 'object',
        properties: { photoPath: { type: 'string' } },
        required: ['photoPath'],
      },
      handler: (args) => ({
        dataUrl: getMenuPhotoDataUrl(asString(args, 'photoPath'), ctx.menuPhotosDir),
      }),
    },
    {
      name: 'pos_import_menu_json',
      description: 'Import/update menu categories, items, variants, and add-ons from JSON payload. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          payload: { type: 'object', description: 'MenuImportPayload ({ categories?, addons?, items })' },
          replaceExisting: { type: 'boolean', description: 'Update existing items matching category+name (default true)' },
          ownerPin: { type: 'string' },
        },
        required: ['payload', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return importMenuFromJson(db, args.payload as MenuImportPayload, {
          replaceExisting: asBoolean(args, 'replaceExisting', true),
        });
      },
    },
    {
      name: 'pos_import_menu_csv',
      description:
        'Import/update menu items from CSV text (requires headers: category, name, dine_in_price_paise). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          csvText: { type: 'string' },
          ownerPin: { type: 'string' },
        },
        required: ['csvText', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return importMenuFromCsv(db, asString(args, 'csvText'));
      },
    },

    // ── 4. Orders, Tables, Billing, Voids & Launch Reset ──────────────────────
    {
      name: 'pos_get_open_orders',
      description: 'List all currently running Dine-In tables and held Takeaway tabs.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => ({ orders: getOpenOrders(db) }),
    },
    {
      name: 'pos_get_order',
      description: 'Fetch a single order by ID including line items, add-ons, payments, and customer.',
      inputSchema: {
        type: 'object',
        properties: { orderId: { type: 'number' } },
        required: ['orderId'],
      },
      handler: (args) => {
        const order = getOrderById(db, asNumber(args, 'orderId'));
        if (!order) throw new Error(`ORDER_NOT_FOUND: ${args.orderId}`);
        return order;
      },
    },
    {
      name: 'pos_list_orders',
      description: 'Search/filter order history by business date, query string (invoice/token/phone/item), or status.',
      inputSchema: {
        type: 'object',
        properties: {
          businessDate: { type: 'string', description: 'YYYY-MM-DD' },
          query: { type: 'string' },
          status: { type: 'string', enum: ['ALL', 'OPEN', 'SETTLED', 'VOIDED', 'CANCELLED'] },
          limit: { type: 'number' },
        },
      },
      handler: (args) => {
        const rawStatus = asOptionalString(args, 'status');
        return {
          orders: listRecentOrders(db, {
            businessDate: asOptionalString(args, 'businessDate'),
            query: asOptionalString(args, 'query'),
            status: rawStatus && rawStatus !== 'ALL' ? (rawStatus as OrderStatus) : undefined,
            limit: asOptionalNumber(args, 'limit'),
          }),
        };
      },
    },
    {
      name: 'pos_save_open_order',
      description:
        'Hold or update a Dine-In table (T1-T12) or Takeaway tab. Saves without printing unless print=true.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          channel: { type: 'string', enum: ['DINE_IN', 'TAKEAWAY', 'SWIGGY', 'ZOMATO'] },
          orderMode: { type: 'string', enum: ['COUNTER_PAY', 'TABLE_TAB', 'AGGREGATOR'] },
          tableNumber: { type: ['string', 'null'] },
          staffId: { type: 'number' },
          items: { type: 'array', items: { type: 'object' } },
          packagingPaise: { type: 'number' },
          discountPaise: { type: 'number' },
          ownerPin: { type: 'string' },
          skipKot: { type: 'boolean' },
          print: { type: 'boolean', description: 'Default false; set true to send KOT to thermal printer' },
        },
        required: ['staffId', 'items'],
      },
      handler: async (args) => {
        const orderId = asOptionalNumber(args, 'orderId');
        const beforeMaxKotId = orderId
          ? ((
              db.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM kots WHERE order_id = ?`).get(orderId) as {
                maxId: number;
              }
            ).maxId ?? 0)
          : 0;
        const channel = (asOptionalString(args, 'channel') ?? 'DINE_IN') as 'DINE_IN' | 'TAKEAWAY';
        const orderMode = (asOptionalString(args, 'orderMode') ??
          (channel === 'DINE_IN' ? 'TABLE_TAB' : 'COUNTER_PAY')) as 'TABLE_TAB' | 'COUNTER_PAY';
        const order = saveOpenOrder(db, {
          orderId,
          channel,
          orderMode,
          tableNumber: (args.tableNumber as string | null | undefined) ?? undefined,
          staffId: asNumber(args, 'staffId'),
          items: args.items as Parameters<typeof saveOpenOrder>[1]['items'],
          packagingPaise: asOptionalNumber(args, 'packagingPaise'),
          discountPaise: asOptionalNumber(args, 'discountPaise'),
          ownerPin: asOptionalString(args, 'ownerPin'),
          skipKot: typeof args.skipKot === 'boolean' ? args.skipKot : undefined,
        });
        const settings = getRestaurantSettings(db);
        const newKots = db
          .prepare(`SELECT * FROM kots WHERE order_id = ? AND id > ? ORDER BY id ASC`)
          .all(order.id, beforeMaxKotId) as Kot[];
        const shouldPrint = asBoolean(args, 'print', false);
        const printResults: McpPrintResult[] = [];
        for (const kot of newKots) {
          printResults.push(
            await emitPrintOutput(
              ctx,
              settings,
              `KOT #${kot.kot_number_daily}`,
              formatKotEscPos(kot, order, settings),
              shouldPrint,
            ),
          );
        }
        return { order, printResults };
      },
    },
    {
      name: 'pos_move_or_merge_table',
      description: 'Move an open Dine-In order to an empty table or merge it into an occupied table.',
      inputSchema: {
        type: 'object',
        properties: {
          fromOrderId: { type: 'number' },
          targetTableNumber: { type: 'string', description: 'e.g. T1..T12' },
          staffId: { type: 'number' },
        },
        required: ['fromOrderId', 'targetTableNumber', 'staffId'],
      },
      handler: (args) =>
        moveOrMergeTable(
          db,
          asNumber(args, 'fromOrderId'),
          asString(args, 'targetTableNumber'),
          asNumber(args, 'staffId'),
        ),
    },
    {
      name: 'pos_cancel_kot_item',
      description: 'Reduce/cancel a KOT-printed item quantity with reason and Owner PIN. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          orderItemId: { type: 'number' },
          newQty: { type: 'number' },
          reason: { type: 'string' },
          ownerPin: { type: 'string' },
          print: { type: 'boolean' },
        },
        required: ['orderId', 'orderItemId', 'newQty', 'reason', 'ownerPin'],
      },
      handler: async (args) => {
        const { order, cancelKot } = cancelKotItem(
          db,
          asNumber(args, 'orderId'),
          asNumber(args, 'orderItemId'),
          asNumber(args, 'newQty'),
          asString(args, 'reason'),
          requireOwnerAuth(db, args.ownerPin),
        );
        const settings = getRestaurantSettings(db);
        const shouldPrint = asBoolean(args, 'print', false);
        const printResults = [
          await emitPrintOutput(
            ctx,
            settings,
            `CANCEL KOT #${cancelKot.kot_number_daily}`,
            formatKotEscPos(cancelKot, order, settings),
            shouldPrint,
          ),
        ];
        return { order, cancelKot, printResults };
      },
    },
    {
      name: 'pos_settle_order',
      description:
        'Settle/pay an order (Cash/UPI/Card/Split/Aggregator Sec 9(5)), assign GST invoice, generate A5 receipt PDF for WhatsApp if phone supplied. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          channel: { type: 'string', enum: ['DINE_IN', 'TAKEAWAY', 'SWIGGY', 'ZOMATO'] },
          orderMode: { type: 'string', enum: ['COUNTER_PAY', 'TABLE_TAB', 'AGGREGATOR'] },
          tableNumber: { type: ['string', 'null'] },
          externalAggregatorId: { type: ['string', 'null'] },
          staffId: { type: 'number' },
          items: { type: 'array', items: { type: 'object' } },
          packagingPaise: { type: 'number' },
          discountPaise: { type: 'number' },
          ownerPin: { type: 'string' },
          payments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                method: { type: 'string', enum: ['CASH', 'UPI', 'CARD', 'AGGREGATOR_PAYOUT'] },
                amountPaise: { type: 'number' },
                cashTenderedPaise: { type: 'number' },
                reference: { type: 'string' },
              },
              required: ['method', 'amountPaise'],
            },
          },
          customerPhone: { type: 'string' },
          customerName: { type: 'string' },
          print: { type: 'boolean', description: 'Default false; set true to send KOT/Bill to thermal printer' },
        },
        required: ['staffId', 'payments'],
      },
      handler: async (args) => {
        const orderId = asOptionalNumber(args, 'orderId');
        const beforeMaxKotId = orderId
          ? ((
              db.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM kots WHERE order_id = ?`).get(orderId) as {
                maxId: number;
              }
            ).maxId ?? 0)
          : 0;
        const result = settleOrder(db, {
          orderId,
          channel: asOptionalString(args, 'channel') as 'DINE_IN' | 'TAKEAWAY' | 'SWIGGY' | 'ZOMATO' | undefined,
          orderMode: asOptionalString(args, 'orderMode') as 'COUNTER_PAY' | 'TABLE_TAB' | 'AGGREGATOR' | undefined,
          tableNumber: (args.tableNumber as string | null | undefined) ?? undefined,
          externalAggregatorId: (args.externalAggregatorId as string | null | undefined) ?? undefined,
          staffId: asNumber(args, 'staffId'),
          items: Array.isArray(args.items)
            ? (args.items as Parameters<typeof settleOrder>[1]['items'])
            : undefined,
          packagingPaise: asOptionalNumber(args, 'packagingPaise'),
          discountPaise: asOptionalNumber(args, 'discountPaise'),
          ownerPin: asOptionalString(args, 'ownerPin'),
          payments: args.payments as Array<{
            method: PaymentMethod;
            amountPaise: number;
            cashTenderedPaise?: number;
            reference?: string;
          }>,
          customerPhone: asOptionalString(args, 'customerPhone'),
          customerName: asOptionalString(args, 'customerName'),
        });
        const settings = getRestaurantSettings(db);
        if (result.outboxItem) {
          try {
            const pdfPath = await buildReceiptPdf(result, settings, ctx.receiptsDir);
            db.prepare(`UPDATE whatsapp_outbox SET pdf_path = ? WHERE id = ?`).run(
              pdfPath,
              result.outboxItem.id,
            );
            result.outboxItem.pdf_path = pdfPath;
          } catch (err) {
            console.error('[MCP] Receipt PDF generation failed:', err);
          }
        }
        const shouldPrint = asBoolean(args, 'print', false);
        const printResults: McpPrintResult[] = [];
        for (const kot of result.kots.filter((k) => k.id > beforeMaxKotId)) {
          printResults.push(
            await emitPrintOutput(
              ctx,
              settings,
              `KOT #${kot.kot_number_daily}`,
              formatKotEscPos(kot, result.order, settings),
              shouldPrint,
            ),
          );
        }
        printResults.push(
          await emitPrintOutput(
            ctx,
            settings,
            `Bill ${result.order.invoice_number ?? result.order.id}`,
            formatCustomerBillEscPos(result.order, settings, { logoRaster: cachedLogo(settings) }),
            shouldPrint,
          ),
        );
        return { result, printResults };
      },
    },
    {
      name: 'pos_void_order',
      description: 'Void a settled invoice, issue a Credit Note (CN/<FY>/<seq>), and optionally restore stock. Requires Owner PIN. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          reason: { type: 'string' },
          restoreStock: { type: 'boolean' },
          ownerPin: { type: 'string' },
          print: { type: 'boolean' },
        },
        required: ['orderId', 'reason', 'restoreStock', 'ownerPin'],
      },
      handler: async (args) => {
        const { order, creditNote } = voidOrderWithCreditNote(
          db,
          asNumber(args, 'orderId'),
          asString(args, 'reason'),
          asBoolean(args, 'restoreStock'),
          requireOwnerAuth(db, args.ownerPin),
        );
        const settings = getRestaurantSettings(db);
        const shouldPrint = asBoolean(args, 'print', false);
        const printResults = [
          await emitPrintOutput(
            ctx,
            settings,
            `Credit Note ${creditNote.credit_note_number}`,
            formatCreditNoteEscPos(creditNote, order, settings),
            shouldPrint,
          ),
        ];
        return { order, creditNote, printResults };
      },
    },
    {
      name: 'pos_lookup_customer',
      description: 'Look up a customer by phone number (normalized to Indian +91 E.164 format).',
      inputSchema: {
        type: 'object',
        properties: { phone: { type: 'string' } },
        required: ['phone'],
      },
      handler: (args) => ({ customer: lookupCustomerByPhone(db, asString(args, 'phone')) }),
    },
    {
      name: 'pos_reset_launch_day',
      description:
        'Settings -> Launch Day Reset: wipe all orders, KOTs, payments, Credit Notes, WhatsApp outbox, and invoice counters while keeping menu, settings, staff, and inventory quantities. Requires Owner PIN AND confirm="CONFIRM_RESET".',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: { type: 'string' },
          confirm: { type: 'string', description: 'Must equal exact string CONFIRM_RESET' },
        },
        required: ['ownerPin', 'confirm'],
      },
      handler: (args) => {
        if (asString(args, 'confirm') !== 'CONFIRM_RESET') {
          throw new Error('CONFIRMATION_REQUIRED: Pass confirm="CONFIRM_RESET" to reset test orders.');
        }
        resetTestOrdersForLaunchDay(db, requireOwnerAuth(db, args.ownerPin));
        return { reset: true };
      },
    },

    // ── 5. Inventory & Raw Stock Valuation ────────────────────────────────────
    {
      name: 'pos_get_inventory_summary',
      description: 'Get raw stock items, quantities, unit costs, low-stock alerts, and total stock worth. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: { ownerPin: { type: 'string' } },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return getInventorySummary(db);
      },
    },
    {
      name: 'pos_upsert_inventory_item',
      description: 'Create or edit a raw stock item. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          name: { type: 'string' },
          unit: { type: 'string', enum: ['g', 'kg', 'ml', 'L', 'pcs'] },
          currentQty: { type: 'number' },
          unitCostPaise: { type: 'number' },
          lowStockThreshold: { type: 'number' },
          trackingMode: { type: 'string', enum: ['MANUAL', 'AUTO_SALE'] },
          ownerPin: { type: 'string' },
        },
        required: ['name', 'unit', 'unitCostPaise', 'lowStockThreshold', 'trackingMode', 'ownerPin'],
      },
      handler: (args) =>
        upsertInventoryItem(db, {
          id: asOptionalNumber(args, 'id'),
          name: asString(args, 'name'),
          unit: asString(args, 'unit') as InventoryUnit,
          currentQty: asOptionalNumber(args, 'currentQty'),
          unitCostPaise: asNumber(args, 'unitCostPaise'),
          lowStockThreshold: asNumber(args, 'lowStockThreshold'),
          trackingMode: asString(args, 'trackingMode') as TrackingMode,
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        }),
    },
    {
      name: 'pos_record_stock_movement',
      description: 'Record a PURCHASE, WASTAGE, or ADJUSTMENT stock movement. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          inventoryItemId: { type: 'number' },
          movementType: { type: 'string', enum: ['PURCHASE', 'WASTAGE', 'ADJUSTMENT'] },
          qty: { type: 'number' },
          unitCostPaise: { type: 'number' },
          note: { type: 'string' },
          ownerPin: { type: 'string' },
        },
        required: ['inventoryItemId', 'movementType', 'qty', 'ownerPin'],
      },
      handler: (args) =>
        recordStockMovement(db, {
          inventoryItemId: asNumber(args, 'inventoryItemId'),
          movementType: asString(args, 'movementType') as 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT',
          qty: asNumber(args, 'qty'),
          unitCostPaise: asOptionalNumber(args, 'unitCostPaise'),
          note: asOptionalString(args, 'note'),
          ownerPin: requireOwnerAuth(db, args.ownerPin),
        }),
    },

    // ── 6. Reports & CSV Export ───────────────────────────────────────────────
    {
      name: 'pos_get_daily_report',
      description: 'Get Daily GST & sales breakdown (YYYY-MM-DD) net of Credit Notes. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          businessDate: { type: 'string', description: 'YYYY-MM-DD' },
          ownerPin: { type: 'string' },
        },
        required: ['businessDate', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return getDailyReport(db, asString(args, 'businessDate'));
      },
    },
    {
      name: 'pos_get_monthly_report',
      description: 'Get Monthly GST & sales breakdown (YYYY-MM) net of Credit Notes. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          yearMonth: { type: 'string', description: 'YYYY-MM' },
          ownerPin: { type: 'string' },
        },
        required: ['yearMonth', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        return getMonthlyReport(db, asString(args, 'yearMonth'));
      },
    },
    {
      name: 'pos_export_report_csv',
      description: 'Export Daily or Monthly GST report to formula-safe CSV text (and optionally write to outputPath). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          periodType: { type: 'string', enum: ['DAILY', 'MONTHLY'] },
          periodValue: { type: 'string', description: 'YYYY-MM-DD or YYYY-MM' },
          ownerPin: { type: 'string' },
          outputPath: { type: 'string', description: 'Optional file path to save the CSV on disk' },
        },
        required: ['periodType', 'periodValue', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const periodType = asString(args, 'periodType') as 'DAILY' | 'MONTHLY';
        const periodValue = asString(args, 'periodValue');
        const report =
          periodType === 'DAILY'
            ? getDailyReport(db, periodValue)
            : getMonthlyReport(db, periodValue);
        const settings = getRestaurantSettings(db);
        const csv = exportReportCsv(report, settings.currency_symbol);
        const outputPath = asOptionalString(args, 'outputPath')?.trim();
        if (outputPath) {
          const resolved = path.resolve(outputPath);
          fs.mkdirSync(path.dirname(resolved), { recursive: true });
          fs.writeFileSync(resolved, csv, 'utf8');
          return { csv, savedPath: resolved };
        }
        return { csv };
      },
    },

    // ── 7. Thermal Printing & Spooler Diagnostics ─────────────────────────────
    {
      name: 'pos_get_printer_status',
      description: 'Check Windows printer spooler readiness (READY / OFFLINE / ERROR) for ATPOS HL-300 or specified printer.',
      inputSchema: {
        type: 'object',
        properties: { printerName: { type: 'string' } },
      },
      handler: (args) => {
        const settings = getRestaurantSettings(db);
        const target = (asOptionalString(args, 'printerName') ?? settings.printer_name).trim() || 'ATPOS HL-300';
        return getWindowsPrinterStatus(target, { virtualPreview: ctx.virtualPreview });
      },
    },
    {
      name: 'pos_print_proforma',
      description: 'Format or print a Proforma Draft Bill for an order. Default print=false returns readable receipt preview.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          print: { type: 'boolean' },
        },
        required: ['orderId'],
      },
      handler: async (args) => {
        const order = getOrderById(db, asNumber(args, 'orderId'));
        if (!order) throw new Error(`ORDER_NOT_FOUND: ${args.orderId}`);
        const settings = getRestaurantSettings(db);
        const buf = formatCustomerBillEscPos(order, settings, {
          isProforma: true,
          logoRaster: cachedLogo(settings),
        });
        return emitPrintOutput(ctx, settings, `Proforma #${order.id}`, buf, asBoolean(args, 'print', false));
      },
    },
    {
      name: 'pos_reprint_bill',
      description: 'Format or print a duplicate Customer Tax Invoice for a settled/voided order. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          print: { type: 'boolean' },
        },
        required: ['orderId'],
      },
      handler: async (args) => {
        const order = getOrderById(db, asNumber(args, 'orderId'));
        if (!order) throw new Error(`ORDER_NOT_FOUND: ${args.orderId}`);
        if ((order.status !== 'SETTLED' && order.status !== 'VOIDED') || !order.invoice_number) {
          throw new Error('ORDER_NOT_INVOICED');
        }
        const settings = getRestaurantSettings(db);
        const buf = formatCustomerBillEscPos(order, settings, {
          isDuplicate: true,
          logoRaster: cachedLogo(settings),
        });
        return emitPrintOutput(
          ctx,
          settings,
          `Duplicate Bill ${order.invoice_number}`,
          buf,
          asBoolean(args, 'print', false),
        );
      },
    },
    {
      name: 'pos_reprint_kot',
      description: 'Format or print a duplicate Kitchen Order Ticket (KOT). Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          kotId: { type: 'number' },
          print: { type: 'boolean' },
        },
        required: ['orderId', 'kotId'],
      },
      handler: async (args) => {
        const orderId = asNumber(args, 'orderId');
        const kotId = asNumber(args, 'kotId');
        const order = getOrderById(db, orderId);
        if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
        const kot = db.prepare(`SELECT * FROM kots WHERE id = ? AND order_id = ?`).get(kotId, orderId) as
          | Kot
          | undefined;
        if (!kot) throw new Error(`KOT_NOT_FOUND: ${kotId}`);
        const settings = getRestaurantSettings(db);
        const buf = formatKotEscPos(kot, order, settings, { isDuplicate: true });
        return emitPrintOutput(
          ctx,
          settings,
          `Duplicate KOT #${kot.kot_number_daily}`,
          buf,
          asBoolean(args, 'print', false),
        );
      },
    },
    {
      name: 'pos_reprint_credit_note',
      description: 'Format or print a Credit Note for a voided order. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'number' },
          print: { type: 'boolean' },
        },
        required: ['orderId'],
      },
      handler: async (args) => {
        const orderId = asNumber(args, 'orderId');
        const order = getOrderById(db, orderId);
        if (!order) throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
        const cnRow = db
          .prepare(`SELECT * FROM credit_notes WHERE original_order_id = ?`)
          .get(orderId) as (Omit<CreditNote, 'restore_stock'> & { restore_stock: number }) | undefined;
        if (!cnRow) throw new Error(`CREDIT_NOTE_NOT_FOUND: ${orderId}`);
        const settings = getRestaurantSettings(db);
        const buf = formatCreditNoteEscPos(
          { ...cnRow, restore_stock: cnRow.restore_stock === 1 },
          order,
          settings,
        );
        return emitPrintOutput(
          ctx,
          settings,
          `Credit Note ${cnRow.credit_note_number}`,
          buf,
          asBoolean(args, 'print', false),
        );
      },
    },
    {
      name: 'pos_print_daily_zreport',
      description: 'Format or print a Daily Z-Report for YYYY-MM-DD. Requires Owner PIN. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: {
          businessDate: { type: 'string', description: 'YYYY-MM-DD' },
          ownerPin: { type: 'string' },
          print: { type: 'boolean' },
        },
        required: ['businessDate', 'ownerPin'],
      },
      handler: async (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const businessDate = asString(args, 'businessDate');
        const report = getDailyReport(db, businessDate);
        const settings = getRestaurantSettings(db);
        const buf = formatDailyZReportEscPos(report, settings);
        return emitPrintOutput(ctx, settings, `Z-Report ${businessDate}`, buf, asBoolean(args, 'print', false));
      },
    },
    {
      name: 'pos_test_print',
      description: 'Settings -> Printer & Logo Test Print: format or print sample Bill + KOT. Default print=false.',
      inputSchema: {
        type: 'object',
        properties: { print: { type: 'boolean' } },
      },
      handler: async (args) => {
        const settings = getRestaurantSettings(db);
        const { order, kot } = buildTestPrintSamples(settings);
        const shouldPrint = asBoolean(args, 'print', false);
        const billOutcome = await emitPrintOutput(
          ctx,
          settings,
          'Test Bill',
          formatCustomerBillEscPos(order, settings, { logoRaster: cachedLogo(settings) }),
          shouldPrint,
        );
        const kotOutcome = await emitPrintOutput(
          ctx,
          settings,
          'Test KOT',
          formatKotEscPos(kot, order, settings),
          shouldPrint,
        );
        return { outcomes: [billOutcome, kotOutcome] };
      },
    },
    {
      name: 'pos_retry_print',
      description: 'Retry a failed raw ESC/POS print payload (base64) against the configured thermal printer.',
      inputSchema: {
        type: 'object',
        properties: {
          rawBase64: { type: 'string' },
          label: { type: 'string' },
        },
        required: ['rawBase64', 'label'],
      },
      handler: async (args) => {
        const settings = getRestaurantSettings(db);
        const buf = Buffer.from(asString(args, 'rawBase64'), 'base64');
        return emitPrintOutput(ctx, settings, asString(args, 'label'), buf, true);
      },
    },
  ];
}
