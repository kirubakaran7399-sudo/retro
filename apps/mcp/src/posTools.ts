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
  countRecentOrders,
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
import type { McpToolAnnotations, McpToolDefinition } from './stdioServer';

const ANNOT_READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const ANNOT_READ_HW: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const ANNOT_WRITE_IDEM: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const ANNOT_WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const ANNOT_EXT_WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const ANNOT_DESTRUCTIVE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const TOOL_METADATA: Record<string, { title: string; annotations: McpToolAnnotations }> = {
  pos_verify_pin: { title: 'Verify Staff PIN', annotations: ANNOT_READ_ONLY },
  pos_list_staff: { title: 'List Active Staff', annotations: ANNOT_READ_ONLY },
  pos_update_staff_pin: { title: 'Update Staff PIN', annotations: ANNOT_WRITE_IDEM },
  pos_get_settings: { title: 'Get Public Settings', annotations: ANNOT_READ_ONLY },
  pos_get_owner_settings: { title: 'Get Owner Settings', annotations: ANNOT_READ_ONLY },
  pos_update_settings: { title: 'Update POS Settings', annotations: ANNOT_WRITE_IDEM },
  pos_run_backup_now: { title: 'Run Database Backup Now', annotations: ANNOT_DESTRUCTIVE },
  pos_get_backup_status: { title: 'Get Backup Status', annotations: ANNOT_READ_ONLY },
  pos_list_whatsapp_outbox: { title: 'List WhatsApp Outbox', annotations: ANNOT_READ_ONLY },
  pos_retry_whatsapp: { title: 'Retry WhatsApp Receipt', annotations: ANNOT_EXT_WRITE },
  pos_get_catalog: { title: 'Get Menu Catalog', annotations: ANNOT_READ_ONLY },
  pos_upsert_category: { title: 'Create or Update Category', annotations: ANNOT_WRITE_IDEM },
  pos_upsert_menu_item: { title: 'Create or Update Menu Item', annotations: ANNOT_WRITE_IDEM },
  pos_upsert_menu_variant: { title: 'Create or Update Menu Variant', annotations: ANNOT_WRITE_IDEM },
  pos_upsert_addon: { title: 'Create or Update Add-on', annotations: ANNOT_WRITE_IDEM },
  pos_toggle_menu_availability: { title: 'Toggle Item Availability', annotations: ANNOT_WRITE_IDEM },
  pos_upload_menu_photo: { title: 'Upload Menu Item Photo', annotations: ANNOT_WRITE_IDEM },
  pos_remove_menu_photo: { title: 'Remove Menu Item Photo', annotations: ANNOT_DESTRUCTIVE },
  pos_get_menu_photo: { title: 'Get Menu Item Photo', annotations: ANNOT_READ_ONLY },
  pos_import_menu_json: { title: 'Import Menu from JSON', annotations: ANNOT_DESTRUCTIVE },
  pos_import_menu_csv: { title: 'Import Menu from CSV', annotations: ANNOT_DESTRUCTIVE },
  pos_get_open_orders: { title: 'Get Running Tables & Held Orders', annotations: ANNOT_READ_ONLY },
  pos_get_order: { title: 'Get Order Details', annotations: ANNOT_READ_ONLY },
  pos_list_orders: { title: 'Search Order History', annotations: ANNOT_READ_ONLY },
  pos_save_open_order: { title: 'Hold or Update Open Order', annotations: ANNOT_EXT_WRITE },
  pos_move_or_merge_table: { title: 'Move or Merge Table', annotations: ANNOT_WRITE },
  pos_cancel_kot_item: { title: 'Cancel Printed KOT Item', annotations: ANNOT_DESTRUCTIVE },
  pos_settle_order: { title: 'Settle & Pay Order', annotations: ANNOT_EXT_WRITE },
  pos_void_order: { title: 'Void Order & Issue Credit Note', annotations: ANNOT_DESTRUCTIVE },
  pos_lookup_customer: { title: 'Lookup Customer by Phone', annotations: ANNOT_READ_ONLY },
  pos_reset_launch_day: { title: 'Reset Test Orders for Launch Day', annotations: ANNOT_DESTRUCTIVE },
  pos_get_inventory_summary: { title: 'Get Inventory & Stock Worth', annotations: ANNOT_READ_ONLY },
  pos_upsert_inventory_item: { title: 'Create or Edit Stock Item', annotations: ANNOT_WRITE_IDEM },
  pos_record_stock_movement: { title: 'Record Stock Movement', annotations: ANNOT_WRITE },
  pos_get_daily_report: { title: 'Get Daily GST Sales Report', annotations: ANNOT_READ_ONLY },
  pos_get_monthly_report: { title: 'Get Monthly GST Sales Report', annotations: ANNOT_READ_ONLY },
  pos_export_report_csv: { title: 'Export GST Report CSV', annotations: ANNOT_DESTRUCTIVE },
  pos_get_printer_status: { title: 'Check Thermal Printer Status', annotations: ANNOT_READ_HW },
  pos_print_proforma: { title: 'Preview or Print Proforma Bill', annotations: ANNOT_EXT_WRITE },
  pos_reprint_bill: { title: 'Preview or Reprint Bill', annotations: ANNOT_EXT_WRITE },
  pos_reprint_kot: { title: 'Preview or Reprint KOT', annotations: ANNOT_EXT_WRITE },
  pos_reprint_credit_note: { title: 'Preview or Reprint Credit Note', annotations: ANNOT_EXT_WRITE },
  pos_print_daily_zreport: { title: 'Preview or Print Daily Z-Report', annotations: ANNOT_EXT_WRITE },
  pos_test_print: { title: 'Preview or Run Printer Test Print', annotations: ANNOT_EXT_WRITE },
  pos_retry_print: { title: 'Retry Failed Print Job', annotations: ANNOT_EXT_WRITE },
};

type RawToolDef = Omit<McpToolDefinition, 'title' | 'annotations'>;

export interface PosRuntimeContext {
  db: Database.Database;
  userDataDir: string;
  defaultBackupDir: string;
  receiptsDir: string;
  menuPhotosDir: string;
  exportsDir: string;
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
  if (ownerPin === undefined || ownerPin === null || ownerPin === '') {
    throw new Error('INVALID_OWNER_PIN');
  }
  const owner = verifyOwnerPin(db, ownerPin as string);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  return ownerPin as string;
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

function resolveConfinedPath(baseDir: string, requestedPath: string, requiredExt?: string): string {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, requestedPath);
  const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
  const normTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  if (normTarget !== normBase && !normTarget.startsWith(normBase + path.sep)) {
    throw new Error(`INVALID_PATH: Path must stay inside ${base}`);
  }
  if (requiredExt && path.extname(resolved).toLowerCase() !== requiredExt) {
    throw new Error(`INVALID_PATH: Expected ${requiredExt} file extension.`);
  }
  return resolved;
}

function validateRelayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('INVALID_RELAY_URL');
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  if (!isHttps && !isLocalHttp) {
    throw new Error('INVALID_RELAY_URL');
  }
  return trimmed;
}

function resolveBackupDir(ctx: PosRuntimeContext, settings: RestaurantSettings, explicitDir?: string): string {
  if (explicitDir !== undefined) {
    const trimmed = explicitDir.trim();
    if (!trimmed) return ctx.defaultBackupDir;
    return resolveConfinedPath(ctx.userDataDir, trimmed);
  }
  const configured = settings.backup_dir.trim();
  return configured || ctx.defaultBackupDir;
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

  const rawTools: RawToolDef[] = [
    // ── 1. Auth & Staff PINs (Settings Tab 5) ─────────────────────────────────
    {
      name: 'pos_verify_pin',
      description:
        'Verify a strictly 4-digit (0-9) staff PIN (Cashier or Owner) and return the active staff session. After 8 failed login tries, login locks into Owner-Only recovery mode.',
      inputSchema: {
        type: 'object',
        properties: {
          pin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit staff PIN (0-9)',
          },
        },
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
        properties: {
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: 'Owner PIN',
          },
        },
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
          newPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: 'New 4-digit numeric PIN',
          },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: 'Current Owner PIN',
          },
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
      description:
        'Read Owner Settings (relay_secret masked with relay_secret_configured indicator). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: 'Owner PIN',
          },
        },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const settings = getRestaurantSettings(db);
        return {
          ...settings,
          relay_secret: '',
          relay_secret_configured: Boolean(settings.relay_secret.trim()),
        };
      },
    },
    {
      name: 'pos_update_settings',
      description:
        'Update any Settings page fields (Café & GST, Printer & Logo, Backups & WhatsApp Relay). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: 'Owner PIN',
          },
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
        const allowedSettingKeys = new Set([
          'restaurant_name',
          'address',
          'phone',
          'gstin',
          'fssai_license',
          'sac_code',
          'place_of_supply',
          'invoice_prefix',
          'credit_note_prefix',
          'aggregator_prefix',
          'business_day_cutoff_hour',
          'printer_name',
          'currency_symbol',
          'logo_path',
          'backup_dir',
          'backup_retention_days',
          'relay_url',
          'relay_secret',
          'whatsapp_template_name',
        ]);
        const patch: Partial<Record<keyof RestaurantSettings, string>> = {};
        for (const [k, v] of Object.entries(rawPatch as Record<string, unknown>)) {
          if (!allowedSettingKeys.has(k)) {
            throw new Error(`INVALID_SETTING_KEY: ${k}`);
          }
          if (v !== undefined && v !== null) {
            const val = String(v);
            if (k === 'relay_url') {
              patch.relay_url = validateRelayUrl(val);
            } else if ((k === 'backup_dir' || k === 'logo_path') && val.trim()) {
              patch[k] = resolveConfinedPath(ctx.userDataDir, val.trim());
            } else {
              patch[k as keyof RestaurantSettings] = val;
            }
          }
        }
        const updated = updateRestaurantSettings(db, patch, pin);
        ctx.logoCache.clear();
        return {
          ...updated,
          relay_secret: '',
          relay_secret_configured: Boolean(updated.relay_secret.trim()),
        };
      },
    },
    {
      name: 'pos_run_backup_now',
      description: 'Run an atomic SQLite backup snapshot and prune older backups. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
          status: {
            type: 'string',
            enum: ['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED'],
          },
          limit: { type: 'number', description: 'Page size 1-200 (default 50)' },
          offset: { type: 'number', description: 'Zero-based pagination offset (default 0)' },
        },
        required: ['ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const status = asOptionalString(args, 'status');
        if (
          status !== undefined &&
          !['PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED'].includes(status)
        ) {
          throw new Error(`INVALID_ARGUMENT: Invalid WhatsApp outbox status "${status}".`);
        }
        const limit = Math.max(1, Math.min(200, Math.round(asOptionalNumber(args, 'limit') ?? 50)));
        const offset = Math.max(0, Math.round(asOptionalNumber(args, 'offset') ?? 0));
        const totalRow = (status
          ? db.prepare(`SELECT COUNT(*) AS cnt FROM whatsapp_outbox WHERE status = ?`).get(status)
          : db.prepare(`SELECT COUNT(*) AS cnt FROM whatsapp_outbox`).get()) as { cnt: number };
        const rows = status
          ? (db
              .prepare(
                `SELECT * FROM whatsapp_outbox WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
              )
              .all(status, limit, offset) as WhatsappOutboxItem[])
          : (db
              .prepare(`SELECT * FROM whatsapp_outbox ORDER BY id DESC LIMIT ? OFFSET ?`)
              .all(limit, offset) as WhatsappOutboxItem[]);
        const hasMore = offset + rows.length < totalRow.cnt;
        return {
          items: rows,
          total: totalRow.cnt,
          count: rows.length,
          offset,
          has_more: hasMore,
          next_offset: hasMore ? offset + rows.length : null,
        };
      },
    },
    {
      name: 'pos_retry_whatsapp',
      description:
        'Re-queue a WhatsApp receipt outbox item and optionally attempt delivery via relay. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          outboxId: { type: 'number' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
          deliverNow: { type: 'boolean', description: 'Attempt immediate HTTP send if relay_url is configured' },
        },
        required: ['outboxId', 'ownerPin'],
      },
      handler: async (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const outboxId = asNumber(args, 'outboxId');
        const item = retryOutboxItem(db, outboxId);
        let attemptedCount = 0;
        let updatedItem: WhatsappOutboxItem = item;
        if (asBoolean(args, 'deliverNow', false)) {
          attemptedCount = await processOutboxOnce(db, getRestaurantSettings(db), ctx.receiptsDir);
          const refreshed = db
            .prepare(`SELECT * FROM whatsapp_outbox WHERE id = ?`)
            .get(outboxId) as WhatsappOutboxItem | undefined;
          if (refreshed) updatedItem = refreshed;
        }
        return {
          item: updatedItem,
          attemptedCount,
          delivered: updatedItem.status === 'SENT',
        };
      },
    },

    // ── 3. Catalog, Menu CRUD, Photos & Importers (Settings Tab 2) ────────────
    {
      name: 'pos_get_catalog',
      description:
        'Get menu categories, items (with variants/add-ons/availability), and add-ons. Supports categoryId, query, limit (default 50, max 500), and offset pagination.',
      inputSchema: {
        type: 'object',
        properties: {
          categoryId: { type: 'number', description: 'Optional category ID filter' },
          query: { type: 'string', description: 'Optional substring search on item name or short code' },
          limit: { type: 'number', description: 'Max items per page 1-500 (default 50)' },
          offset: { type: 'number', description: 'Zero-based pagination offset (default 0)' },
        },
      },
      handler: (args) => {
        const full = getCatalog(db);
        const categoryId = asOptionalNumber(args, 'categoryId');
        const q = asOptionalString(args, 'query')?.trim().toLowerCase();
        const filtered = full.items.filter((item) => {
          if (categoryId !== undefined && item.category_id !== categoryId) return false;
          if (q) {
            const hay = `${item.name} ${item.short_code ?? ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        const limit = Math.max(1, Math.min(500, Math.round(asOptionalNumber(args, 'limit') ?? 50)));
        const offset = Math.max(0, Math.round(asOptionalNumber(args, 'offset') ?? 0));
        const pageItems = filtered.slice(offset, offset + limit);
        const hasMore = offset + pageItems.length < filtered.length;
        return {
          categories: full.categories,
          addons: full.addons,
          items: pageItems,
          totalItems: filtered.length,
          count: pageItems.length,
          offset,
          has_more: hasMore,
          next_offset: hasMore ? offset + pageItems.length : null,
        };
      },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          isVeg: { type: 'boolean' },
          isAvailable: { type: 'boolean' },
          stockItemId: { type: ['number', 'null'] },
          addonIds: { type: 'array', items: { type: 'number' } },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
      description: 'Set/replace a menu item photo from a base64 image data URL (data:image/...;base64,...). Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          menuItemId: { type: 'number' },
          sourcePathOrDataUrl: { type: 'string', description: 'Base64 data URL (data:image/png|jpeg|jpg|webp;base64,...)' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
        },
        required: ['menuItemId', 'sourcePathOrDataUrl', 'ownerPin'],
      },
      handler: (args) => {
        const source = asString(args, 'sourcePathOrDataUrl').trim();
        if (!source.startsWith('data:image/')) {
          throw new Error('INVALID_ARGUMENT: MCP menu photo upload accepts data:image/...;base64,... URLs only.');
        }
        return uploadMenuItemPhoto(
          db,
          asNumber(args, 'menuItemId'),
          source,
          ctx.menuPhotosDir,
          requireOwnerAuth(db, args.ownerPin),
        );
      },
    },
    {
      name: 'pos_remove_menu_photo',
      description: 'Remove a menu item photo from disk and DB. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          menuItemId: { type: 'number' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
      description:
        'Search/filter order history by business date, query string (invoice/token/phone/item), or status with pagination.',
      inputSchema: {
        type: 'object',
        properties: {
          businessDate: { type: 'string', description: 'YYYY-MM-DD' },
          query: { type: 'string' },
          status: { type: 'string', enum: ['ALL', 'OPEN', 'SETTLED', 'VOIDED', 'CANCELLED'] },
          limit: { type: 'number', description: 'Page size 1-500 (default 50)' },
          offset: { type: 'number', description: 'Zero-based pagination offset (default 0)' },
        },
      },
      handler: (args) => {
        const rawStatus = asOptionalString(args, 'status');
        if (
          rawStatus !== undefined &&
          !['ALL', 'OPEN', 'SETTLED', 'VOIDED', 'CANCELLED'].includes(rawStatus)
        ) {
          throw new Error(`INVALID_ARGUMENT: Invalid order status "${rawStatus}".`);
        }
        const statusFilter = rawStatus && rawStatus !== 'ALL' ? (rawStatus as OrderStatus) : undefined;
        const businessDate = asOptionalString(args, 'businessDate');
        const query = asOptionalString(args, 'query');
        const limit = Math.max(1, Math.min(500, Math.round(asOptionalNumber(args, 'limit') ?? 50)));
        const offset = Math.max(0, Math.round(asOptionalNumber(args, 'offset') ?? 0));
        const total = countRecentOrders(db, { businessDate, query, status: statusFilter });
        const page = listRecentOrders(db, {
          businessDate,
          query,
          status: statusFilter,
          limit,
          offset,
        });
        const hasMore = offset + page.length < total;
        return {
          orders: page,
          total,
          count: page.length,
          offset,
          has_more: hasMore,
          next_offset: hasMore ? offset + page.length : null,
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
          channel: { type: 'string', enum: ['DINE_IN', 'TAKEAWAY'] },
          orderMode: { type: 'string', enum: ['COUNTER_PAY', 'TABLE_TAB'] },
          tableNumber: { type: ['string', 'null'] },
          staffId: { type: 'number' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                orderItemId: { type: 'number' },
                menuItemId: { type: 'number' },
                variantId: { type: ['number', 'null'] },
                qty: { type: 'number' },
                discountPaise: { type: 'number' },
                notes: { type: ['string', 'null'] },
                addons: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { addonId: { type: 'number' }, qtyPerItem: { type: 'number' } },
                    required: ['addonId'],
                  },
                },
              },
              required: ['menuItemId', 'qty'],
            },
          },
          packagingPaise: { type: 'number' },
          discountPaise: { type: 'number' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
          skipKot: { type: 'boolean' },
          print: { type: 'boolean', description: 'Default false; set true to send KOT to thermal printer' },
        },
        required: ['staffId', 'items'],
      },
      handler: async (args) => {
        if (!Array.isArray(args.items)) {
          throw new Error('INVALID_ARGUMENT: "items" must be an array.');
        }
        const tableNumber = args.tableNumber === null ? null : asOptionalString(args, 'tableNumber');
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
          tableNumber,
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                orderItemId: { type: 'number' },
                menuItemId: { type: 'number' },
                variantId: { type: ['number', 'null'] },
                qty: { type: 'number' },
                discountPaise: { type: 'number' },
                notes: { type: ['string', 'null'] },
                addons: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { addonId: { type: 'number' }, qtyPerItem: { type: 'number' } },
                    required: ['addonId'],
                  },
                },
              },
              required: ['menuItemId', 'qty'],
            },
          },
          packagingPaise: { type: 'number' },
          discountPaise: { type: 'number' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
        required: ['staffId'],
      },
      handler: async (args) => {
        if (args.items !== undefined && !Array.isArray(args.items)) {
          throw new Error('INVALID_ARGUMENT: "items" must be an array.');
        }
        if (args.payments !== undefined && !Array.isArray(args.payments)) {
          throw new Error('INVALID_ARGUMENT: "payments" must be an array.');
        }
        const tableNumber = args.tableNumber === null ? null : asOptionalString(args, 'tableNumber');
        const externalAggregatorId =
          args.externalAggregatorId === null ? null : asOptionalString(args, 'externalAggregatorId');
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
          tableNumber,
          externalAggregatorId,
          staffId: asNumber(args, 'staffId'),
          items: args.items as Parameters<typeof settleOrder>[1]['items'],
          packagingPaise: asOptionalNumber(args, 'packagingPaise'),
          discountPaise: asOptionalNumber(args, 'discountPaise'),
          ownerPin: asOptionalString(args, 'ownerPin'),
          payments: (args.payments ?? []) as Array<{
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
        properties: {
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
        },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
          outputPath: { type: 'string', description: 'Optional file path to save the CSV on disk' },
        },
        required: ['periodType', 'periodValue', 'ownerPin'],
      },
      handler: (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const periodType = asString(args, 'periodType');
        if (periodType !== 'DAILY' && periodType !== 'MONTHLY') {
          throw new Error('INVALID_ARGUMENT: "periodType" must be DAILY or MONTHLY.');
        }
        const periodValue = asString(args, 'periodValue');
        const report =
          periodType === 'DAILY'
            ? getDailyReport(db, periodValue)
            : getMonthlyReport(db, periodValue);
        const settings = getRestaurantSettings(db);
        const csv = exportReportCsv(report, settings.currency_symbol);
        const outputPath = asOptionalString(args, 'outputPath')?.trim();
        if (outputPath) {
          const resolved = resolveConfinedPath(ctx.exportsDir, outputPath, '.csv');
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
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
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
      description: 'Retry a failed raw ESC/POS print payload (base64) against the configured thermal printer. Requires Owner PIN.',
      inputSchema: {
        type: 'object',
        properties: {
          rawBase64: { type: 'string' },
          label: { type: 'string' },
          ownerPin: {
            type: 'string',
            pattern: '^\\d{4}$',
            minLength: 4,
            maxLength: 4,
            description: '4-digit Owner PIN (0-9)',
          },
        },
        required: ['rawBase64', 'label', 'ownerPin'],
      },
      handler: async (args) => {
        requireOwnerAuth(db, args.ownerPin);
        const settings = getRestaurantSettings(db);
        const buf = Buffer.from(asString(args, 'rawBase64'), 'base64');
        return emitPrintOutput(ctx, settings, asString(args, 'label'), buf, true);
      },
    },
  ];

  return rawTools.map((tool) => {
    const meta = TOOL_METADATA[tool.name];
    if (!meta) {
      throw new Error(`MISSING_TOOL_METADATA: ${tool.name}`);
    }
    return {
      ...tool,
      title: meta.title,
      annotations: meta.annotations,
    };
  });
}
