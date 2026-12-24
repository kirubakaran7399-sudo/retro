import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  normalizeIndianPhone,
  SPECIAL_99_OFFER_CATEGORY_NAME,
  type Addon,
  type Category,
  type CreditNote,
  type Customer,
  type Kot,
  type MenuItem,
  type MenuItemVariant,
  type Order,
  type OrderItem,
  type OrderItemAddon,
  type OrderStatus,
  type OrderWithItems,
  type Payment,
  type RestaurantSettings,
  type Special99OfferStatus,
  type StaffRole,
  type StaffUser,
  type WhatsappOutboxItem,
} from '@retro/shared';
import type {
  CatalogData,
  MenuItemWithDetails,
  OrderHistoryEntry,
  UpsertAddonInputDto,
  UpsertMenuItemInputDto,
  UpsertVariantInputDto,
} from '../../shared/posApi';
import { DEFAULT_SETTINGS, ensureSpecial99OfferMenu } from '../db/seed';
import { validateLogoBmp } from '../printing/escposFormatter';
import { verifyOwnerPin } from './authService';

interface CategoryRow {
  id: number;
  name: string;
  sort_order: number;
  is_active: number;
}

interface MenuItemRow {
  id: number;
  category_id: number;
  name: string;
  short_code: string | null;
  has_variants: number;
  dine_in_price_paise: number;
  takeaway_price_paise: number;
  swiggy_price_paise: number;
  zomato_price_paise: number;
  stock_item_id: number | null;
  is_available: number;
  is_veg: number;
  photo_path: string | null;
  sort_order: number;
  created_at: string;
}

interface VariantRow {
  id: number;
  menu_item_id: number;
  name: string;
  dine_in_price_paise: number;
  takeaway_price_paise: number;
  swiggy_price_paise: number;
  zomato_price_paise: number;
  stock_item_id: number | null;
  sort_order: number;
  is_active: number;
}

interface AddonRow {
  id: number;
  name: string;
  price_paise: number;
  stock_item_id: number | null;
  is_global: number;
  is_active: number;
  sort_order: number;
}

interface CreditNoteRow extends Omit<CreditNote, 'restore_stock'> {
  restore_stock: number;
}

function requireOwner(db: Database.Database, ownerPin: string): void {
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
}

export function getRestaurantSettings(db: Database.Database): RestaurantSettings {
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    map[row.key] = row.value;
  }

  const cutoff = Number(map.business_day_cutoff_hour);
  const retention = Number(map.backup_retention_days);
  const rawGst = (map.gst_enabled ?? 'true').trim().toLowerCase();
  const gstEnabled = rawGst !== 'false' && rawGst !== '0';
  const printerWidthMm: 80 | 58 = Number(map.printer_width_mm) === 58 ? 58 : 80;

  return {
    restaurant_name: map.restaurant_name,
    address: map.address,
    phone: map.phone,
    gstin: map.gstin,
    fssai_license: map.fssai_license,
    sac_code: map.sac_code,
    place_of_supply: map.place_of_supply,
    invoice_prefix: map.invoice_prefix,
    credit_note_prefix: map.credit_note_prefix,
    aggregator_prefix: map.aggregator_prefix,
    business_day_cutoff_hour: Number.isFinite(cutoff) ? cutoff : 4,
    printer_name: map.printer_name,
    printer_width_mm: printerWidthMm,
    gst_enabled: gstEnabled,
    currency_symbol: map.currency_symbol || 'Rs.',
    logo_path: map.logo_path,
    receipt_footer: map.receipt_footer ?? '',
    backup_dir: map.backup_dir,
    backup_retention_days: Number.isFinite(retention) && retention > 0 ? retention : 30,
    relay_url: map.relay_url,
    relay_secret: map.relay_secret,
    whatsapp_template_name: map.whatsapp_template_name,
  };
}

export function updateRestaurantSettings(
  db: Database.Database,
  patch: Partial<Record<keyof RestaurantSettings, string>>,
  ownerPin: string,
): RestaurantSettings {
  requireOwner(db, ownerPin);
  const tx = db.transaction(() => {
    if (patch.restaurant_name !== undefined && !patch.restaurant_name.trim()) {
      throw new Error('RESTAURANT_NAME_REQUIRED');
    }
    if (patch.printer_name !== undefined && !patch.printer_name.trim()) {
      throw new Error('PRINTER_NAME_REQUIRED');
    }
    if (patch.business_day_cutoff_hour !== undefined) {
      const rawCutoff = String(patch.business_day_cutoff_hour).trim();
      if (!rawCutoff) {
        throw new Error('INVALID_CUTOFF_HOUR');
      }
      const cutoff = Number(rawCutoff);
      if (!Number.isInteger(cutoff) || cutoff < 0 || cutoff > 23) {
        throw new Error('INVALID_CUTOFF_HOUR');
      }
    }
    if (patch.backup_retention_days !== undefined) {
      const retention = Number(patch.backup_retention_days);
      if (!Number.isInteger(retention) || retention < 1) {
        throw new Error('INVALID_BACKUP_RETENTION');
      }
    }
    const normalizedValues: Partial<Record<string, string>> = {};
    for (const key of ['invoice_prefix', 'credit_note_prefix', 'aggregator_prefix'] as const) {
      if (patch[key] !== undefined) {
        const trimmed = String(patch[key]).trim();
        if (!trimmed || /[/\s]/.test(trimmed)) {
          throw new Error('INVALID_INVOICE_PREFIX');
        }
        normalizedValues[key] = trimmed;
      }
    }
    if (patch.gstin !== undefined) {
      normalizedValues.gstin = String(patch.gstin).trim().toUpperCase();
    }
    if (patch.gst_enabled !== undefined) {
      const rawGst = String(patch.gst_enabled).trim().toLowerCase();
      if (rawGst === 'true' || rawGst === '1') {
        normalizedValues.gst_enabled = 'true';
      } else if (rawGst === 'false' || rawGst === '0') {
        normalizedValues.gst_enabled = 'false';
      } else {
        throw new Error('INVALID_GST_ENABLED');
      }
    }
    if (patch.printer_width_mm !== undefined) {
      const rawWidth = String(patch.printer_width_mm).trim();
      if (rawWidth !== '80' && rawWidth !== '58') {
        throw new Error('INVALID_PRINTER_WIDTH');
      }
      normalizedValues.printer_width_mm = rawWidth;
    }
    if (patch.fssai_license !== undefined) {
      const trimmed = String(patch.fssai_license).trim();
      if (trimmed && !/^\d{14}$/.test(trimmed)) {
        throw new Error('INVALID_FSSAI_LICENSE');
      }
      normalizedValues.fssai_license = trimmed;
    }
    if (patch.currency_symbol !== undefined) {
      const trimmed = String(patch.currency_symbol).trim();
      if (trimmed !== 'Rs.' && trimmed !== '₹') {
        throw new Error('INVALID_CURRENCY_SYMBOL');
      }
      normalizedValues.currency_symbol = trimmed;
    }
    if (patch.relay_url !== undefined) {
      const trimmed = String(patch.relay_url).trim();
      if (trimmed) {
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new Error('INVALID_RELAY_URL');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('INVALID_RELAY_URL');
        }
      }
      normalizedValues.relay_url = trimmed;
    }
    if (patch.receipt_footer !== undefined) {
      const normalized = String(patch.receipt_footer)
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 2)
        .join('\n');
      if (normalized.length > 300) {
        throw new Error('INVALID_RECEIPT_FOOTER');
      }
      normalizedValues.receipt_footer = normalized;
    }
    if (patch.backup_dir !== undefined) {
      const trimmed = String(patch.backup_dir).trim();
      if (trimmed) {
        const resolved = path.resolve(trimmed);
        const probePath = path.join(resolved, `.retro-write-test-${process.pid}-${Date.now()}`);
        try {
          fs.mkdirSync(resolved, { recursive: true });
          fs.writeFileSync(probePath, '');
        } catch {
          throw new Error('INVALID_BACKUP_DIR');
        }
        try {
          fs.unlinkSync(probePath);
        } catch {
          // Best-effort cleanup in case cloud sync holds the empty probe momentarily
        }
      }
      normalizedValues.backup_dir = trimmed;
    }
    if (patch.logo_path !== undefined) {
      const trimmedLogo = String(patch.logo_path).trim();
      if (trimmedLogo) {
        const logoCheck = validateLogoBmp(trimmedLogo);
        if (!logoCheck.ok) {
          throw new Error(`INVALID_LOGO_BMP: ${logoCheck.error}`);
        }
      }
    }

    const allowedKeys = new Set(Object.keys(DEFAULT_SETTINGS));
    const upsert = db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );

    for (const [key, value] of Object.entries(patch)) {
      if (!allowedKeys.has(key) || value === undefined) continue;
      upsert.run(key, normalizedValues[key] ?? String(value));
    }

    return getRestaurantSettings(db);
  });

  return tx.immediate();
}

export function listActiveStaff(db: Database.Database): StaffUser[] {
  const rows = db
    .prepare(
      `SELECT id, name, role, is_active, created_at
       FROM staff_users
       WHERE is_active = 1
       ORDER BY id ASC`,
    )
    .all() as Array<{ id: number; name: string; role: StaffRole; is_active: number; created_at: string }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    is_active: r.is_active === 1,
    created_at: r.created_at,
  }));
}

export function getCatalog(db: Database.Database): CatalogData {
  const categoryRows = db
    .prepare(`SELECT id, name, sort_order, is_active FROM categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`)
    .all() as CategoryRow[];

  const itemRows = db
    .prepare(
      `SELECT m.id, m.category_id, m.name, m.short_code, m.has_variants,
              m.dine_in_price_paise, m.takeaway_price_paise, m.swiggy_price_paise, m.zomato_price_paise,
              m.stock_item_id, m.is_available, m.is_veg, m.photo_path, m.sort_order, m.created_at
       FROM menu_items m
       JOIN categories c ON c.id = m.category_id
       WHERE c.is_active = 1
       ORDER BY m.sort_order ASC, m.id ASC`,
    )
    .all() as MenuItemRow[];

  const variantRows = db
    .prepare(
      `SELECT id, menu_item_id, name,
              dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
              stock_item_id, sort_order, is_active
       FROM menu_item_variants
       ORDER BY sort_order ASC, id ASC`,
    )
    .all() as VariantRow[];

  const addonRows = db
    .prepare(
      `SELECT id, name, price_paise, stock_item_id, is_global, is_active, sort_order
       FROM addons
       ORDER BY sort_order ASC, id ASC`,
    )
    .all() as AddonRow[];

  const itemAddonRows = db
    .prepare(`SELECT menu_item_id, addon_id FROM menu_item_addons`)
    .all() as Array<{ menu_item_id: number; addon_id: number }>;

  const variantsByItem = new Map<number, MenuItemVariant[]>();
  for (const v of variantRows) {
    const list = variantsByItem.get(v.menu_item_id) ?? [];
    list.push({ ...v, is_active: v.is_active === 1 });
    variantsByItem.set(v.menu_item_id, list);
  }

  const addonIdsByItem = new Map<number, number[]>();
  for (const link of itemAddonRows) {
    const list = addonIdsByItem.get(link.menu_item_id) ?? [];
    list.push(link.addon_id);
    addonIdsByItem.set(link.menu_item_id, list);
  }

  const categories: Category[] = categoryRows.map((c) => ({
    ...c,
    is_active: c.is_active === 1,
  }));

  const items: MenuItemWithDetails[] = itemRows.map((item) => ({
    ...item,
    has_variants: item.has_variants === 1,
    is_available: item.is_available === 1,
    is_veg: item.is_veg === 1,
    photo_path: item.photo_path ?? null,
    variants: variantsByItem.get(item.id) ?? [],
    addonIds: addonIdsByItem.get(item.id) ?? [],
  }));

  const addons: Addon[] = addonRows.map((a) => ({
    ...a,
    is_global: a.is_global === 1,
    is_active: a.is_active === 1,
  }));

  return { categories, items, addons };
}

export function getSpecial99OfferStatus(db: Database.Database): Special99OfferStatus {
  const cat = db
    .prepare(`SELECT id, is_active FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`)
    .get(SPECIAL_99_OFFER_CATEGORY_NAME) as { id: number; is_active: number } | undefined;
  if (!cat) {
    return { exists: false, categoryId: null, active: false, itemCount: 0 };
  }
  const itemCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id = ?`)
      .get(cat.id) as { cnt: number }
  ).cnt;
  return {
    exists: true,
    categoryId: cat.id,
    active: cat.is_active === 1,
    itemCount,
  };
}

export function setSpecial99OfferActive(
  db: Database.Database,
  active: boolean,
  ownerPin: string,
): Special99OfferStatus {
  requireOwner(db, ownerPin);
  const tx = db.transaction(() => {
    const existing = db
      .prepare(`SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`)
      .get(SPECIAL_99_OFFER_CATEGORY_NAME) as { id: number } | undefined;
    const categoryId = existing ? existing.id : ensureSpecial99OfferMenu(db).categoryId;
    db.prepare(`UPDATE categories SET is_active = ? WHERE id = ?`).run(
      active ? 1 : 0,
      categoryId,
    );
    const itemCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id = ?`)
        .get(categoryId) as { cnt: number }
    ).cnt;
    return {
      exists: true,
      categoryId,
      active,
      itemCount,
    };
  });
  return tx.immediate();
}

export function upsertCategory(
  db: Database.Database,
  input: { id?: number; name: string; sortOrder?: number; ownerPin: string },
): Category {
  requireOwner(db, input.ownerPin);
  const tx = db.transaction(() => {
    const trimmed = input.name.trim();
    if (!trimmed) {
      throw new Error('CATEGORY_NAME_REQUIRED');
    }

    if (input.id !== undefined) {
      const dup = db
        .prepare(`SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ?`)
        .get(trimmed, input.id) as { id: number } | undefined;
      if (dup) {
        throw new Error(`CATEGORY_ALREADY_EXISTS: ${trimmed}`);
      }
      const row = db
        .prepare(
          `UPDATE categories
           SET name = ?, sort_order = COALESCE(?, sort_order), is_active = 1
           WHERE id = ?
           RETURNING id, name, sort_order, is_active`,
        )
        .get(trimmed, input.sortOrder ?? null, input.id) as CategoryRow | undefined;
      if (!row) {
        throw new Error(`CATEGORY_NOT_FOUND: ${input.id}`);
      }
      return { ...row, is_active: row.is_active === 1 };
    }

    const dup = db
      .prepare(`SELECT id, is_active FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`)
      .get(trimmed) as { id: number; is_active: number } | undefined;
    if (dup) {
      if (dup.is_active === 1) {
        throw new Error(`CATEGORY_ALREADY_EXISTS: ${trimmed}`);
      }
      const reactivated = db
        .prepare(
          `UPDATE categories
           SET name = ?, sort_order = COALESCE(?, sort_order), is_active = 1
           WHERE id = ?
           RETURNING id, name, sort_order, is_active`,
        )
        .get(trimmed, input.sortOrder ?? null, dup.id) as CategoryRow;
      return { ...reactivated, is_active: reactivated.is_active === 1 };
    }

    const row = db
      .prepare(
        `INSERT INTO categories (name, sort_order, is_active)
         VALUES (?, ?, 1)
         RETURNING id, name, sort_order, is_active`,
      )
      .get(trimmed, input.sortOrder ?? 99) as CategoryRow;

    return { ...row, is_active: row.is_active === 1 };
  });

  return tx.immediate();
}

function assertValidPaise(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new Error(`INVALID_PAISE_PRICE: ${label}`);
  }
  return value;
}

function mapMenuItemRow(row: MenuItemRow): MenuItem {
  return {
    ...row,
    has_variants: row.has_variants === 1,
    is_available: row.is_available === 1,
    is_veg: row.is_veg === 1,
    photo_path: row.photo_path ?? null,
  };
}

export function upsertMenuItem(db: Database.Database, input: UpsertMenuItemInputDto): MenuItem {
  requireOwner(db, input.ownerPin);
  const tx = db.transaction(() => {
    const name = input.name.trim();
    if (!name) {
      throw new Error('MENU_ITEM_NAME_REQUIRED');
    }

    const dineIn = assertValidPaise(input.dineInPricePaise, 'dineInPricePaise');
    const takeaway = assertValidPaise(input.takeawayPricePaise, 'takeawayPricePaise');
    const swiggy = assertValidPaise(input.swiggyPricePaise, 'swiggyPricePaise');
    const zomato = assertValidPaise(input.zomatoPricePaise, 'zomatoPricePaise');
    const existingRowForVariants =
      input.id !== undefined
        ? (db.prepare(`SELECT has_variants FROM menu_items WHERE id = ?`).get(input.id) as
            | { has_variants: number }
            | undefined)
        : undefined;
    if (
      (!existingRowForVariants || existingRowForVariants.has_variants === 0) &&
      dineIn === 0 &&
      takeaway === 0 &&
      swiggy === 0 &&
      zomato === 0
    ) {
      throw new Error('POSITIVE_PRICE_REQUIRED');
    }

    const shortCode = input.shortCode?.trim() ? input.shortCode.trim().toUpperCase() : null;
    const stockItemId = input.stockItemId ?? null;
    const isAvailable = input.isAvailable ? 1 : 0;

    if (input.id !== undefined) {
      const dupName = db
        .prepare(`SELECT id FROM menu_items WHERE category_id = ? AND LOWER(TRIM(name)) = LOWER(?) AND id != ?`)
        .get(input.categoryId, name, input.id) as { id: number } | undefined;
      if (dupName) {
        throw new Error(`MENU_ITEM_ALREADY_EXISTS: ${name}`);
      }
    } else {
      const dupName = db
        .prepare(`SELECT id FROM menu_items WHERE category_id = ? AND LOWER(TRIM(name)) = LOWER(?)`)
        .get(input.categoryId, name) as { id: number } | undefined;
      if (dupName) {
        throw new Error(`MENU_ITEM_ALREADY_EXISTS: ${name}`);
      }
    }

    const conflictTargetId = input.id ?? -1;

    if (shortCode) {
      const clash = db
        .prepare(`SELECT id FROM menu_items WHERE UPPER(short_code) = ? AND id != ?`)
        .get(shortCode, conflictTargetId) as { id: number } | undefined;
      if (clash) {
        throw new Error(`SHORT_CODE_ALREADY_EXISTS: ${shortCode}`);
      }
    }

    let row: MenuItemRow | undefined;
    if (input.id !== undefined) {
      const existingRow = db
        .prepare(`SELECT is_veg, photo_path FROM menu_items WHERE id = ?`)
        .get(input.id) as { is_veg: number; photo_path: string | null } | undefined;
      if (!existingRow) {
        throw new Error(`MENU_ITEM_NOT_FOUND: ${input.id}`);
      }
      const nextIsVeg = input.isVeg === undefined ? existingRow.is_veg : input.isVeg ? 1 : 0;
      const nextPhotoPath = input.photoPath === undefined ? existingRow.photo_path : input.photoPath;

      row = db
        .prepare(
          `UPDATE menu_items
           SET category_id = ?, name = ?, short_code = ?,
               dine_in_price_paise = ?, takeaway_price_paise = ?,
               swiggy_price_paise = ?, zomato_price_paise = ?,
               stock_item_id = ?, is_available = ?, is_veg = ?, photo_path = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(
          input.categoryId,
          name,
          shortCode,
          dineIn,
          takeaway,
          swiggy,
          zomato,
          stockItemId,
          isAvailable,
          nextIsVeg,
          nextPhotoPath,
          input.id,
        ) as MenuItemRow | undefined;
      if (!row) {
        throw new Error(`MENU_ITEM_NOT_FOUND: ${input.id}`);
      }
    } else {
      const isVegVal = input.isVeg === false ? 0 : 1;
      const photoPathVal = input.photoPath ?? null;
      row = db
        .prepare(
          `INSERT INTO menu_items (
             category_id, name, short_code, has_variants,
             dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
             stock_item_id, is_available, is_veg, photo_path, sort_order
           ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 99)
           RETURNING *`,
        )
        .get(
          input.categoryId,
          name,
          shortCode,
          dineIn,
          takeaway,
          swiggy,
          zomato,
          stockItemId,
          isAvailable,
          isVegVal,
          photoPathVal,
        ) as MenuItemRow;
    }

    if (input.addonIds !== undefined) {
      db.prepare(`DELETE FROM menu_item_addons WHERE menu_item_id = ?`).run(row.id);
      const insertLink = db.prepare(`INSERT OR IGNORE INTO menu_item_addons (menu_item_id, addon_id) VALUES (?, ?)`);
      for (const addonId of input.addonIds) {
        insertLink.run(row.id, addonId);
      }
    }

    return mapMenuItemRow(row);
  });

  return tx.immediate();
}

export function upsertMenuItemVariant(db: Database.Database, input: UpsertVariantInputDto): MenuItemVariant {
  requireOwner(db, input.ownerPin);
  const tx = db.transaction(() => {
    const name = input.name.trim();
    if (!name) {
      throw new Error('VARIANT_NAME_REQUIRED');
    }

    const dineIn = assertValidPaise(input.dineInPricePaise, 'dineInPricePaise');
    const takeaway = assertValidPaise(input.takeawayPricePaise ?? dineIn, 'takeawayPricePaise');
    const swiggy = assertValidPaise(input.swiggyPricePaise ?? takeaway, 'swiggyPricePaise');
    const zomato = assertValidPaise(input.zomatoPricePaise ?? swiggy, 'zomatoPricePaise');
    const stockItemId = input.stockItemId ?? null;
    const isActive = input.isActive === false ? 0 : 1;
    if (isActive === 1 && dineIn === 0 && takeaway === 0 && swiggy === 0 && zomato === 0) {
      throw new Error('POSITIVE_PRICE_REQUIRED');
    }

    let row: VariantRow | undefined;
    if (input.id !== undefined) {
      const dup = db
        .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND LOWER(TRIM(name)) = LOWER(?) AND id != ?`)
        .get(input.menuItemId, name, input.id) as { id: number } | undefined;
      if (dup) {
        throw new Error(`VARIANT_ALREADY_EXISTS: ${name}`);
      }

      row = db
        .prepare(
          `UPDATE menu_item_variants
           SET name = ?, dine_in_price_paise = ?, takeaway_price_paise = ?,
               swiggy_price_paise = ?, zomato_price_paise = ?, stock_item_id = ?, is_active = ?
           WHERE id = ? AND menu_item_id = ?
           RETURNING *`,
        )
        .get(name, dineIn, takeaway, swiggy, zomato, stockItemId, isActive, input.id, input.menuItemId) as
        | VariantRow
        | undefined;
      if (!row) {
        throw new Error(`VARIANT_NOT_FOUND: ${input.id}`);
      }
    } else {
      const dup = db
        .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND LOWER(TRIM(name)) = LOWER(?)`)
        .get(input.menuItemId, name) as { id: number } | undefined;
      if (dup) {
        throw new Error(`VARIANT_ALREADY_EXISTS: ${name}`);
      }

      row = db
        .prepare(
          `INSERT INTO menu_item_variants (
             menu_item_id, name, dine_in_price_paise, takeaway_price_paise,
             swiggy_price_paise, zomato_price_paise, stock_item_id, sort_order, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 99, ?)
           RETURNING *`,
        )
        .get(input.menuItemId, name, dineIn, takeaway, swiggy, zomato, stockItemId, isActive) as VariantRow;
    }

    const activeCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM menu_item_variants WHERE menu_item_id = ? AND is_active = 1`)
        .get(input.menuItemId) as { cnt: number }
    ).cnt;
    if (activeCount > 0) {
      db.prepare(`UPDATE menu_items SET has_variants = 1 WHERE id = ?`).run(input.menuItemId);
    } else {
      const parent = db
        .prepare(
          `SELECT dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise
           FROM menu_items WHERE id = ?`,
        )
        .get(input.menuItemId) as
        | {
            dine_in_price_paise: number;
            takeaway_price_paise: number;
            swiggy_price_paise: number;
            zomato_price_paise: number;
          }
        | undefined;
      const allZeroBase =
        parent !== undefined &&
        parent.dine_in_price_paise === 0 &&
        parent.takeaway_price_paise === 0 &&
        parent.swiggy_price_paise === 0 &&
        parent.zomato_price_paise === 0;
      db.prepare(
        allZeroBase
          ? `UPDATE menu_items SET has_variants = 0, is_available = 0 WHERE id = ?`
          : `UPDATE menu_items SET has_variants = 0 WHERE id = ?`,
      ).run(input.menuItemId);
    }

    return {
      ...row,
      is_active: row.is_active === 1,
    };
  });

  return tx.immediate();
}

export function upsertAddon(db: Database.Database, input: UpsertAddonInputDto): Addon {
  requireOwner(db, input.ownerPin);
  const tx = db.transaction(() => {
    const name = input.name.trim();
    if (!name) {
      throw new Error('ADDON_NAME_REQUIRED');
    }
    const pricePaise = assertValidPaise(input.pricePaise, 'pricePaise');
    const stockItemId = input.stockItemId ?? null;
    const isGlobal = input.isGlobal ? 1 : 0;
    const isActive = input.isActive === false ? 0 : 1;

    let row: AddonRow | undefined;
    if (input.id !== undefined) {
      const dup = db
        .prepare(`SELECT id FROM addons WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ?`)
        .get(name, input.id) as { id: number } | undefined;
      if (dup) {
        throw new Error(`ADDON_ALREADY_EXISTS: ${name}`);
      }

      row = db
        .prepare(
          `UPDATE addons
           SET name = ?, price_paise = ?, stock_item_id = ?, is_global = ?, is_active = ?
           WHERE id = ?
           RETURNING *`,
        )
        .get(name, pricePaise, stockItemId, isGlobal, isActive, input.id) as AddonRow | undefined;
      if (!row) {
        throw new Error(`ADDON_NOT_FOUND: ${input.id}`);
      }
    } else {
      const dup = db
        .prepare(`SELECT id FROM addons WHERE LOWER(TRIM(name)) = LOWER(?)`)
        .get(name) as { id: number } | undefined;
      if (dup) {
        throw new Error(`ADDON_ALREADY_EXISTS: ${name}`);
      }

      row = db
        .prepare(
          `INSERT INTO addons (name, price_paise, stock_item_id, is_global, is_active, sort_order)
           VALUES (?, ?, ?, ?, ?, 99)
           RETURNING *`,
        )
        .get(name, pricePaise, stockItemId, isGlobal, isActive) as AddonRow;
    }

    return {
      ...row,
      is_global: row.is_global === 1,
      is_active: row.is_active === 1,
    };
  });

  return tx.immediate();
}

export function toggleMenuItemAvailability(
  db: Database.Database,
  menuItemId: number,
  isAvailable: boolean,
  auth: { staffId?: number; ownerPin?: string },
): void {
  let authorized = false;
  if (auth.ownerPin !== undefined && auth.ownerPin !== '') {
    if (!verifyOwnerPin(db, auth.ownerPin)) {
      throw new Error('INVALID_OWNER_PIN');
    }
    authorized = true;
  } else if (auth.staffId !== undefined) {
    const activeStaff = db
      .prepare(`SELECT id FROM staff_users WHERE id = ? AND is_active = 1`)
      .get(auth.staffId) as { id: number } | undefined;
    if (activeStaff) {
      authorized = true;
    }
  }

  if (!authorized) {
    throw new Error(auth.ownerPin !== undefined && auth.staffId === undefined ? 'INVALID_OWNER_PIN' : 'UNAUTHORIZED_STAFF');
  }

  if (isAvailable) {
    const item = db
      .prepare(
        `SELECT has_variants, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise
         FROM menu_items WHERE id = ?`,
      )
      .get(menuItemId) as
      | {
          has_variants: number;
          dine_in_price_paise: number;
          takeaway_price_paise: number;
          swiggy_price_paise: number;
          zomato_price_paise: number;
        }
      | undefined;
    if (!item) {
      throw new Error(`MENU_ITEM_NOT_FOUND: ${menuItemId}`);
    }
    if (
      item.has_variants === 0 &&
      item.dine_in_price_paise === 0 &&
      item.takeaway_price_paise === 0 &&
      item.swiggy_price_paise === 0 &&
      item.zomato_price_paise === 0
    ) {
      throw new Error('POSITIVE_PRICE_REQUIRED');
    }
  }

  const res = db
    .prepare(`UPDATE menu_items SET is_available = ? WHERE id = ?`)
    .run(isAvailable ? 1 : 0, menuItemId);
  if (res.changes === 0) {
    throw new Error(`MENU_ITEM_NOT_FOUND: ${menuItemId}`);
  }
}

export const PHOTO_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
};
const DATA_URL_EXT_BY_SUBTYPE: Record<string, string> = {
  png: '.png',
  jpeg: '.jpg',
  jpg: '.jpg',
  webp: '.webp',
};
const MAX_UPLOAD_PHOTO_BYTES = 15 * 1024 * 1024;
const ALLOWED_PHOTO_EXTENSIONS = new Set(Object.keys(PHOTO_MIME_BY_EXT));

function deleteManagedPhotoIfLocal(photoPath: string | null, photosDir: string): void {
  if (!photoPath) return;
  const prefix = 'retro-media://menu-photos/';
  if (!photoPath.startsWith(prefix)) return;
  const fileName = path.basename(decodeURIComponent(photoPath.slice(prefix.length)));
  if (!fileName) return;
  const resolvedDir = path.resolve(photosDir);
  const target = path.resolve(resolvedDir, fileName);
  if (target.startsWith(resolvedDir + path.sep)) {
    try {
      fs.rmSync(target, { force: true });
    } catch {
      // Best-effort cleanup of stale photo file
    }
  }
}

export function uploadMenuItemPhoto(
  db: Database.Database,
  menuItemId: number,
  sourcePath: string,
  photosDir: string,
  ownerPin: string,
): MenuItem {
  requireOwner(db, ownerPin);
  const existing = db.prepare(`SELECT * FROM menu_items WHERE id = ?`).get(menuItemId) as
    | MenuItemRow
    | undefined;
  if (!existing) {
    throw new Error(`MENU_ITEM_NOT_FOUND: ${menuItemId}`);
  }

  const trimmedSource = sourcePath.trim();
  if (!trimmedSource) {
    throw new Error('INVALID_IMAGE_FILE');
  }

  const resolvedPhotosDir = path.resolve(photosDir);
  fs.mkdirSync(resolvedPhotosDir, { recursive: true });

  let fileName: string;
  let destPath: string;
  if (trimmedSource.startsWith('data:image/')) {
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(
      trimmedSource,
    );
    if (!match) {
      throw new Error('UNSUPPORTED_IMAGE_FORMAT: data-url');
    }
    const ext = DATA_URL_EXT_BY_SUBTYPE[match[1].toLowerCase()];
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!ext || buffer.length === 0 || buffer.length > MAX_UPLOAD_PHOTO_BYTES) {
      throw new Error('INVALID_IMAGE_FILE');
    }
    fileName = `item-${menuItemId}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
    destPath = path.join(resolvedPhotosDir, fileName);
    fs.writeFileSync(destPath, buffer);
  } else {
    const resolvedSource = path.resolve(trimmedSource);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolvedSource);
    } catch {
      throw new Error('IMAGE_FILE_NOT_FOUND');
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPLOAD_PHOTO_BYTES) {
      throw new Error('INVALID_IMAGE_FILE');
    }

    const ext = path.extname(resolvedSource).toLowerCase();
    if (!ALLOWED_PHOTO_EXTENSIONS.has(ext)) {
      throw new Error(`UNSUPPORTED_IMAGE_FORMAT: ${ext || 'none'}`);
    }

    fileName = `item-${menuItemId}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
    destPath = path.join(resolvedPhotosDir, fileName);
    fs.copyFileSync(resolvedSource, destPath);
  }

  const mediaUrl = `retro-media://menu-photos/${encodeURIComponent(fileName)}`;
  const updated = db
    .prepare(`UPDATE menu_items SET photo_path = ? WHERE id = ? RETURNING *`)
    .get(mediaUrl, menuItemId) as MenuItemRow;

  if (existing.photo_path && existing.photo_path !== mediaUrl) {
    deleteManagedPhotoIfLocal(existing.photo_path, resolvedPhotosDir);
  }
  return mapMenuItemRow(updated);
}

export function removeMenuItemPhoto(
  db: Database.Database,
  menuItemId: number,
  photosDir: string,
  ownerPin: string,
): MenuItem {
  requireOwner(db, ownerPin);
  const existing = db.prepare(`SELECT * FROM menu_items WHERE id = ?`).get(menuItemId) as
    | MenuItemRow
    | undefined;
  if (!existing) {
    throw new Error(`MENU_ITEM_NOT_FOUND: ${menuItemId}`);
  }

  const updated = db
    .prepare(`UPDATE menu_items SET photo_path = NULL WHERE id = ? RETURNING *`)
    .get(menuItemId) as MenuItemRow;

  deleteManagedPhotoIfLocal(existing.photo_path, path.resolve(photosDir));
  return mapMenuItemRow(updated);
}

const ALLOWED_DATA_URL_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_DATA_URL_CHARS = Math.ceil((MAX_UPLOAD_PHOTO_BYTES * 4) / 3) + 64;

export function getMenuPhotoDataUrl(photoPath: string, photosDir: string): string | null {
  const trimmed = photoPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:')) {
    if (trimmed.length > MAX_DATA_URL_CHARS) return null;
    return ALLOWED_DATA_URL_IMAGE_RE.test(trimmed) ? trimmed : null;
  }

  const prefix = 'retro-media://menu-photos/';
  let fileName: string;
  if (trimmed.startsWith(prefix)) {
    try {
      fileName = path.basename(decodeURIComponent(trimmed.slice(prefix.length)));
    } catch {
      return null;
    }
  } else if (path.basename(trimmed) === trimmed) {
    fileName = trimmed;
  } else {
    return null;
  }

  if (!fileName) return null;
  const resolvedDir = path.resolve(photosDir);
  const target = path.resolve(resolvedDir, fileName);
  if (!target.startsWith(resolvedDir + path.sep)) {
    return null;
  }

  const mime = PHOTO_MIME_BY_EXT[path.extname(target).toLowerCase()];
  if (!mime) return null;

  try {
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UPLOAD_PHOTO_BYTES) {
      return null;
    }
    const buf = fs.readFileSync(target);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function hydrateOrderFull(db: Database.Database, orderRow: Order): OrderWithItems {
  const items = db
    .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`)
    .all(orderRow.id) as OrderItem[];
  const selectAddons = db.prepare(`SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id ASC`);
  const hydratedItems = items.map((item) => ({
    ...item,
    addons: selectAddons.all(item.id) as OrderItemAddon[],
  }));

  const payments = db
    .prepare(`SELECT * FROM payments WHERE order_id = ? ORDER BY id ASC`)
    .all(orderRow.id) as Payment[];

  const customer = orderRow.customer_id
    ? ((db.prepare(`SELECT * FROM customers WHERE id = ?`).get(orderRow.customer_id) as Customer | undefined) ??
      null)
    : null;

  return {
    ...orderRow,
    items: hydratedItems,
    payments,
    customer,
  };
}

export function getOpenOrders(db: Database.Database): OrderWithItems[] {
  const rows = db
    .prepare(`SELECT * FROM orders WHERE status = 'OPEN' ORDER BY created_at DESC, id DESC`)
    .all() as Order[];
  return rows.map((row) => hydrateOrderFull(db, row));
}

export function getOrderById(db: Database.Database, orderId: number): OrderWithItems | null {
  const row = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
  return row ? hydrateOrderFull(db, row) : null;
}

function buildOrderFilterSql(options?: {
  businessDate?: string;
  query?: string;
  status?: OrderStatus;
}): { whereSql: string; params: Array<string | number> } {
  const query = options?.query?.trim();
  const businessDate = options?.businessDate?.trim();
  const status = options?.status;

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (businessDate) {
    conditions.push(`o.business_date = ?`);
    params.push(businessDate);
  }
  if (status) {
    conditions.push(`o.status = ?`);
    params.push(status);
  }
  if (query) {
    const escaped = query.replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    conditions.push(
      `(COALESCE(o.invoice_number, '') LIKE ? ESCAPE '\\' OR COALESCE(o.table_number, '') LIKE ? ESCAPE '\\' OR COALESCE(o.external_aggregator_id, '') LIKE ? ESCAPE '\\' OR CAST(COALESCE(o.daily_token, '') AS TEXT) LIKE ? ESCAPE '\\' OR COALESCE(c.phone_e164, '') LIKE ? ESCAPE '\\' OR COALESCE(c.name, '') LIKE ? ESCAPE '\\')`,
    );
    params.push(like, like, like, like, like, like);
  }

  return {
    whereSql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export function countRecentOrders(
  db: Database.Database,
  options?: { businessDate?: string; query?: string; status?: OrderStatus },
): number {
  const { whereSql, params } = buildOrderFilterSql(options);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customer_id
       ${whereSql}`,
    )
    .get(...params) as { cnt: number };
  return row.cnt;
}

export function listRecentOrders(
  db: Database.Database,
  options?: { businessDate?: string; query?: string; status?: OrderStatus; limit?: number; offset?: number },
): OrderHistoryEntry[] {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
  const offset = Math.max(options?.offset ?? 0, 0);
  const { whereSql, params } = buildOrderFilterSql(options);
  const rows = db
    .prepare(
      `SELECT o.*
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customer_id
       ${whereSql}
       ORDER BY o.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Order[];

  const selectCn = db.prepare(`SELECT * FROM credit_notes WHERE original_order_id = ?`);
  const selectKots = db.prepare(`SELECT * FROM kots WHERE order_id = ? ORDER BY id ASC`);
  const selectOutbox = db.prepare(
    `SELECT * FROM whatsapp_outbox WHERE order_id = ? ORDER BY id DESC LIMIT 1`,
  );

  return rows.map((row) => {
    const hydrated = hydrateOrderFull(db, row);
    const cnRow = selectCn.get(row.id) as CreditNoteRow | undefined;
    const kots = selectKots.all(row.id) as Kot[];
    const whatsappOutbox = (selectOutbox.get(row.id) as WhatsappOutboxItem | undefined) ?? null;
    return {
      ...hydrated,
      creditNote: cnRow ? { ...cnRow, restore_stock: cnRow.restore_stock === 1 } : null,
      kots,
      whatsappOutbox,
    };
  });
}

export function lookupCustomerByPhone(db: Database.Database, rawPhone: string): Customer | null {
  const normalized = normalizeIndianPhone(rawPhone);
  if (!normalized) {
    return null;
  }
  const row = db
    .prepare(`SELECT * FROM customers WHERE phone_e164 = ?`)
    .get(normalized) as Customer | undefined;
  return row ?? null;
}
