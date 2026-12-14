import type Database from 'better-sqlite3';
import {
  normalizeIndianPhone,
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
  type OrderWithItems,
  type Payment,
  type RestaurantSettings,
  type StaffRole,
  type StaffUser,
} from '@retro/shared';
import type {
  CatalogData,
  MenuItemWithDetails,
  OrderHistoryEntry,
  UpsertAddonInputDto,
  UpsertMenuItemInputDto,
  UpsertVariantInputDto,
} from '../../shared/posApi';
import { DEFAULT_SETTINGS } from '../db/seed';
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
    currency_symbol: map.currency_symbol || 'Rs.',
    logo_path: map.logo_path,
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
  const tx = db.transaction(() => {
    requireOwner(db, ownerPin);
    if (patch.restaurant_name !== undefined && !patch.restaurant_name.trim()) {
      throw new Error('RESTAURANT_NAME_REQUIRED');
    }
    if (patch.printer_name !== undefined && !patch.printer_name.trim()) {
      throw new Error('PRINTER_NAME_REQUIRED');
    }
    if (patch.business_day_cutoff_hour !== undefined) {
      const cutoff = Number(patch.business_day_cutoff_hour);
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

    const allowedKeys = new Set(Object.keys(DEFAULT_SETTINGS));
    const upsert = db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );

    for (const [key, value] of Object.entries(patch)) {
      if (!allowedKeys.has(key) || value === undefined) continue;
      upsert.run(key, String(value));
    }

    return getRestaurantSettings(db);
  });

  return tx();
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
              m.stock_item_id, m.is_available, m.sort_order, m.created_at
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
       WHERE is_active = 1
       ORDER BY sort_order ASC, id ASC`,
    )
    .all() as VariantRow[];

  const addonRows = db
    .prepare(
      `SELECT id, name, price_paise, stock_item_id, is_global, is_active, sort_order
       FROM addons
       WHERE is_active = 1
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

export function upsertCategory(
  db: Database.Database,
  input: { id?: number; name: string; sortOrder?: number; ownerPin: string },
): Category {
  const tx = db.transaction(() => {
    requireOwner(db, input.ownerPin);
    const trimmed = input.name.trim();
    if (!trimmed) {
      throw new Error('CATEGORY_NAME_REQUIRED');
    }

    if (input.id !== undefined) {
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

    const row = db
      .prepare(
        `INSERT INTO categories (name, sort_order, is_active)
         VALUES (?, ?, 1)
         ON CONFLICT(name) DO UPDATE SET
           sort_order = COALESCE(excluded.sort_order, categories.sort_order),
           is_active = 1
         RETURNING id, name, sort_order, is_active`,
      )
      .get(trimmed, input.sortOrder ?? 99) as CategoryRow;

    return { ...row, is_active: row.is_active === 1 };
  });

  return tx();
}

function assertValidPaise(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new Error(`INVALID_PAISE_PRICE: ${label}`);
  }
  return value;
}

export function upsertMenuItem(db: Database.Database, input: UpsertMenuItemInputDto): MenuItem {
  const tx = db.transaction(() => {
    requireOwner(db, input.ownerPin);
    const name = input.name.trim();
    if (!name) {
      throw new Error('MENU_ITEM_NAME_REQUIRED');
    }

    const dineIn = assertValidPaise(input.dineInPricePaise, 'dineInPricePaise');
    const takeaway = assertValidPaise(input.takeawayPricePaise, 'takeawayPricePaise');
    const swiggy = assertValidPaise(input.swiggyPricePaise, 'swiggyPricePaise');
    const zomato = assertValidPaise(input.zomatoPricePaise, 'zomatoPricePaise');
    const shortCode = input.shortCode?.trim() ? input.shortCode.trim().toUpperCase() : null;
    const stockItemId = input.stockItemId ?? null;
    const isAvailable = input.isAvailable ? 1 : 0;

    if (shortCode) {
      const clash = db
        .prepare(`SELECT id FROM menu_items WHERE UPPER(short_code) = ? AND id != ?`)
        .get(shortCode, input.id ?? -1) as { id: number } | undefined;
      if (clash) {
        throw new Error(`SHORT_CODE_ALREADY_EXISTS: ${shortCode}`);
      }
    }

    let row: MenuItemRow | undefined;
    if (input.id !== undefined) {
      row = db
        .prepare(
          `UPDATE menu_items
           SET category_id = ?, name = ?, short_code = ?,
               dine_in_price_paise = ?, takeaway_price_paise = ?,
               swiggy_price_paise = ?, zomato_price_paise = ?,
               stock_item_id = ?, is_available = ?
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
          input.id,
        ) as MenuItemRow | undefined;
      if (!row) {
        throw new Error(`MENU_ITEM_NOT_FOUND: ${input.id}`);
      }
    } else {
      row = db
        .prepare(
          `INSERT INTO menu_items (
             category_id, name, short_code, has_variants,
             dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
             stock_item_id, is_available, sort_order
           ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 99)
           ON CONFLICT(category_id, name) DO UPDATE SET
             short_code = excluded.short_code,
             dine_in_price_paise = excluded.dine_in_price_paise,
             takeaway_price_paise = excluded.takeaway_price_paise,
             swiggy_price_paise = excluded.swiggy_price_paise,
             zomato_price_paise = excluded.zomato_price_paise,
             stock_item_id = excluded.stock_item_id,
             is_available = excluded.is_available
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
        ) as MenuItemRow;
    }

    if (input.addonIds !== undefined) {
      db.prepare(`DELETE FROM menu_item_addons WHERE menu_item_id = ?`).run(row.id);
      const insertLink = db.prepare(`INSERT OR IGNORE INTO menu_item_addons (menu_item_id, addon_id) VALUES (?, ?)`);
      for (const addonId of input.addonIds) {
        insertLink.run(row.id, addonId);
      }
    }

    return {
      ...row,
      has_variants: row.has_variants === 1,
      is_available: row.is_available === 1,
    };
  });

  return tx();
}

export function upsertMenuItemVariant(db: Database.Database, input: UpsertVariantInputDto): MenuItemVariant {
  const tx = db.transaction(() => {
    requireOwner(db, input.ownerPin);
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

    let row: VariantRow | undefined;
    if (input.id !== undefined) {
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
      row = db
        .prepare(
          `INSERT INTO menu_item_variants (
             menu_item_id, name, dine_in_price_paise, takeaway_price_paise,
             swiggy_price_paise, zomato_price_paise, stock_item_id, sort_order, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 99, ?)
           ON CONFLICT(menu_item_id, name) DO UPDATE SET
             dine_in_price_paise = excluded.dine_in_price_paise,
             takeaway_price_paise = excluded.takeaway_price_paise,
             swiggy_price_paise = excluded.swiggy_price_paise,
             zomato_price_paise = excluded.zomato_price_paise,
             stock_item_id = excluded.stock_item_id,
             is_active = excluded.is_active
           RETURNING *`,
        )
        .get(input.menuItemId, name, dineIn, takeaway, swiggy, zomato, stockItemId, isActive) as VariantRow;
    }

    const activeCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM menu_item_variants WHERE menu_item_id = ? AND is_active = 1`)
        .get(input.menuItemId) as { cnt: number }
    ).cnt;
    db.prepare(`UPDATE menu_items SET has_variants = ? WHERE id = ?`).run(activeCount > 0 ? 1 : 0, input.menuItemId);

    return {
      ...row,
      is_active: row.is_active === 1,
    };
  });

  return tx();
}

export function upsertAddon(db: Database.Database, input: UpsertAddonInputDto): Addon {
  const tx = db.transaction(() => {
    requireOwner(db, input.ownerPin);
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
      row = db
        .prepare(
          `INSERT INTO addons (name, price_paise, stock_item_id, is_global, is_active, sort_order)
           VALUES (?, ?, ?, ?, ?, 99)
           ON CONFLICT(name) DO UPDATE SET
             price_paise = excluded.price_paise,
             stock_item_id = excluded.stock_item_id,
             is_global = excluded.is_global,
             is_active = excluded.is_active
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

  return tx();
}

export function toggleMenuItemAvailability(
  db: Database.Database,
  menuItemId: number,
  isAvailable: boolean,
  ownerPin: string,
): void {
  const tx = db.transaction(() => {
    requireOwner(db, ownerPin);
    db.prepare(`UPDATE menu_items SET is_available = ? WHERE id = ?`).run(isAvailable ? 1 : 0, menuItemId);
  });
  tx();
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

export function listRecentOrders(
  db: Database.Database,
  options?: { businessDate?: string; query?: string; limit?: number },
): OrderHistoryEntry[] {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
  const query = options?.query?.trim();
  const businessDate = options?.businessDate?.trim();

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (businessDate) {
    conditions.push(`o.business_date = ?`);
    params.push(businessDate);
  }
  if (query) {
    const like = `%${query}%`;
    conditions.push(
      `(COALESCE(o.invoice_number, '') LIKE ? OR COALESCE(o.table_number, '') LIKE ? OR COALESCE(o.external_aggregator_id, '') LIKE ? OR CAST(COALESCE(o.daily_token, '') AS TEXT) LIKE ? OR COALESCE(c.phone_e164, '') LIKE ? OR COALESCE(c.name, '') LIKE ?)`,
    );
    params.push(like, like, like, like, like, like);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT o.*
       FROM orders o
       LEFT JOIN customers c ON c.id = o.customer_id
       ${whereSql}
       ORDER BY o.id DESC
       LIMIT ?`,
    )
    .all(...params, limit) as Order[];

  const selectCn = db.prepare(`SELECT * FROM credit_notes WHERE original_order_id = ?`);
  const selectKots = db.prepare(`SELECT * FROM kots WHERE order_id = ? ORDER BY id ASC`);

  return rows.map((row) => {
    const hydrated = hydrateOrderFull(db, row);
    const cnRow = selectCn.get(row.id) as CreditNoteRow | undefined;
    const kots = selectKots.all(row.id) as Kot[];
    return {
      ...hydrated,
      creditNote: cnRow ? { ...cnRow, restore_stock: cnRow.restore_stock === 1 } : null,
      kots,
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
