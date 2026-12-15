import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type {
  ImportStats,
  InventoryUnit,
  MenuImportItemPayload,
  MenuImportPayload,
  MenuImportVariantPayload,
  RestaurantSettings,
  TrackingMode,
} from '@retro/shared';
import { hashPin } from './pinCrypto';
import officialMenuJson from './retro_cafeteria_menu_seed.json';

type StringifiedSettings = { [K in keyof RestaurantSettings]: string };

export const DEFAULT_SETTINGS: StringifiedSettings = {
  restaurant_name: 'THE RETRO CAFETERIA',
  address: 'Shop 12, Retro Plaza, Main Market Road',
  phone: '+919876543210',
  gstin: '',
  fssai_license: '',
  sac_code: '996331',
  place_of_supply: 'Maharashtra (27)',
  invoice_prefix: 'RC',
  credit_note_prefix: 'CN',
  aggregator_prefix: 'AGG',
  business_day_cutoff_hour: '4',
  printer_name: 'ATPOS HL-300',
  currency_symbol: 'Rs.',
  logo_path: '',
  backup_dir: '',
  backup_retention_days: '30',
  relay_url: '',
  relay_secret: '',
  whatsapp_template_name: 'retro_bill_receipt',
};

interface SeedInventoryRow {
  name: string;
  unit: InventoryUnit;
  currentQty: number;
  unitCostPaise: number;
  lowStockThreshold: number;
  trackingMode: TrackingMode;
  linkedMenuItemNames?: string[];
}

const DEFAULT_INVENTORY_ITEMS: SeedInventoryRow[] = [
  {
    name: 'Full Cream Milk',
    unit: 'L',
    currentQty: 20,
    unitCostPaise: 6600,
    lowStockThreshold: 5,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Mozzarella Cheese Block',
    unit: 'kg',
    currentQty: 5,
    unitCostPaise: 48000,
    lowStockThreshold: 1.5,
    trackingMode: 'MANUAL',
  },
  {
    name: 'All-Purpose Flour',
    unit: 'kg',
    currentQty: 15,
    unitCostPaise: 4200,
    lowStockThreshold: 3,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Coffee Powder',
    unit: 'kg',
    currentQty: 4,
    unitCostPaise: 110000,
    lowStockThreshold: 1,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Burger Buns',
    unit: 'pcs',
    currentQty: 60,
    unitCostPaise: 1200,
    lowStockThreshold: 15,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Waffle Batter Mix',
    unit: 'kg',
    currentQty: 8,
    unitCostPaise: 24000,
    lowStockThreshold: 2,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Chocolate Sauce',
    unit: 'L',
    currentQty: 6,
    unitCostPaise: 32000,
    lowStockThreshold: 1.5,
    trackingMode: 'MANUAL',
  },
  {
    name: 'Cooking Oil',
    unit: 'L',
    currentQty: 15,
    unitCostPaise: 15500,
    lowStockThreshold: 4,
    trackingMode: 'MANUAL',
  },
];

export const DEFAULT_RETRO_MENU: MenuImportPayload = normalizeMenuImportPayload(
  officialMenuJson as unknown as MenuImportPayload,
);

function nullToUndefined<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

/**
 * Normalizes snake_case JSON menu import payloads (with nullable optional prices)
 * into the canonical camelCase MenuImportPayload shape.
 */
function normalizeMenuImportPayload(raw: MenuImportPayload): MenuImportPayload {
  if (!raw || typeof raw !== 'object') {
    return raw;
  }

  const record = raw as unknown as Record<string, unknown>;

  const categories = Array.isArray(record.categories)
    ? record.categories.map((cat) => {
        if (!cat || typeof cat !== 'object') return cat;
        const c = cat as Record<string, unknown>;
        return {
          name: c.name as string,
          sortOrder: (c.sortOrder ?? c.sort_order) as number | undefined,
        };
      })
    : (record.categories as MenuImportPayload['categories']);

  const addons = Array.isArray(record.addons)
    ? record.addons.map((addon) => {
        if (!addon || typeof addon !== 'object') return addon;
        const a = addon as Record<string, unknown>;
        return {
          name: a.name as string,
          pricePaise: (a.pricePaise ?? a.price_paise) as number,
          isGlobal: (a.isGlobal ?? a.is_global) as boolean | undefined,
          sortOrder: (a.sortOrder ?? a.sort_order) as number | undefined,
        };
      })
    : (record.addons as MenuImportPayload['addons']);

  const items = Array.isArray(record.items)
    ? record.items.map((itemEntry) => {
        if (!itemEntry || typeof itemEntry !== 'object') return itemEntry;
        const e = itemEntry as Record<string, unknown>;
        const rawVariants = e.variants;
        const variants = Array.isArray(rawVariants)
          ? rawVariants.map((variant) => {
              if (!variant || typeof variant !== 'object') return variant;
              const v = variant as Record<string, unknown>;
              return {
                name: v.name as string,
                dineInPricePaise: (v.dineInPricePaise ?? v.dine_in_price_paise) as number,
                takeawayPricePaise: nullToUndefined(
                  (v.takeawayPricePaise ?? v.takeaway_price_paise) as number | null | undefined,
                ),
                swiggyPricePaise: nullToUndefined(
                  (v.swiggyPricePaise ?? v.swiggy_price_paise) as number | null | undefined,
                ),
                zomatoPricePaise: nullToUndefined(
                  (v.zomatoPricePaise ?? v.zomato_price_paise) as number | null | undefined,
                ),
                sortOrder: (v.sortOrder ?? v.sort_order) as number | undefined,
              };
            })
          : (rawVariants as MenuImportVariantPayload[] | undefined);

        return {
          category: e.category as string,
          name: e.name as string,
          shortCode: (e.shortCode ?? e.short_code) as string | null | undefined,
          dineInPricePaise: (e.dineInPricePaise ?? e.dine_in_price_paise) as number,
          takeawayPricePaise: nullToUndefined(
            (e.takeawayPricePaise ?? e.takeaway_price_paise) as number | null | undefined,
          ),
          swiggyPricePaise: nullToUndefined(
            (e.swiggyPricePaise ?? e.swiggy_price_paise) as number | null | undefined,
          ),
          zomatoPricePaise: nullToUndefined(
            (e.zomatoPricePaise ?? e.zomato_price_paise) as number | null | undefined,
          ),
          sortOrder: (e.sortOrder ?? e.sort_order) as number | undefined,
          isAvailable:
            typeof e.isAvailable === 'boolean'
              ? e.isAvailable
              : typeof e.is_available === 'boolean'
                ? e.is_available
                : undefined,
          isVeg:
            typeof e.isVeg === 'boolean'
              ? e.isVeg
              : typeof e.is_veg === 'boolean'
                ? e.is_veg
                : typeof e.is_veg === 'number'
                  ? e.is_veg !== 0
                  : undefined,
          photoPath: (e.photoPath ?? e.photo_path) as string | null | undefined,
          variants,
          addonNames: (e.addonNames ?? e.allowed_addons) as string[] | undefined,
        };
      })
    : (record.items as MenuImportPayload['items']);

  return {
    categories,
    addons,
    items,
  };
}

function assertNonNegativeInt(value: number | undefined, fieldLabel: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
    throw new Error(`INVALID_PAISE_PRICE: ${fieldLabel} must be a non-negative integer`);
  }
}

function validateMenuPayload(payload: MenuImportPayload): void {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.items)) {
    throw new Error('INVALID_MENU_PAYLOAD: items array is required');
  }

  if (payload.categories !== undefined) {
    if (!Array.isArray(payload.categories)) {
      throw new Error('INVALID_MENU_PAYLOAD: categories must be an array');
    }
    for (const cat of payload.categories) {
      if (!cat || typeof cat.name !== 'string' || !cat.name.trim()) {
        throw new Error('INVALID_MENU_PAYLOAD: category name must be non-empty');
      }
    }
  }

  if (payload.addons !== undefined) {
    if (!Array.isArray(payload.addons)) {
      throw new Error('INVALID_MENU_PAYLOAD: addons must be an array');
    }
    for (const addon of payload.addons) {
      if (!addon || typeof addon.name !== 'string' || !addon.name.trim()) {
        throw new Error('INVALID_MENU_PAYLOAD: addon name must be non-empty');
      }
      if (!Number.isInteger(addon.pricePaise) || addon.pricePaise < 0) {
        throw new Error(
          `INVALID_PAISE_PRICE: addon "${addon.name}" pricePaise must be a non-negative integer`,
        );
      }
    }
  }

  for (const entry of payload.items) {
    if (!entry || typeof entry.category !== 'string' || !entry.category.trim()) {
      throw new Error('INVALID_MENU_PAYLOAD: item category must be non-empty');
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error('INVALID_MENU_PAYLOAD: item name must be non-empty');
    }
    if (!Number.isInteger(entry.dineInPricePaise) || entry.dineInPricePaise < 0) {
      throw new Error(
        `INVALID_PAISE_PRICE: item "${entry.name}" dineInPricePaise must be a non-negative integer`,
      );
    }
    assertNonNegativeInt(entry.takeawayPricePaise, `item "${entry.name}" takeawayPricePaise`);
    assertNonNegativeInt(entry.swiggyPricePaise, `item "${entry.name}" swiggyPricePaise`);
    assertNonNegativeInt(entry.zomatoPricePaise, `item "${entry.name}" zomatoPricePaise`);

    if (entry.variants !== undefined) {
      if (!Array.isArray(entry.variants)) {
        throw new Error(`INVALID_MENU_PAYLOAD: variants for "${entry.name}" must be an array`);
      }
      for (const v of entry.variants) {
        if (!v || typeof v.name !== 'string' || !v.name.trim()) {
          throw new Error(`INVALID_MENU_PAYLOAD: variant name for "${entry.name}" must be non-empty`);
        }
        if (!Number.isInteger(v.dineInPricePaise) || v.dineInPricePaise < 0) {
          throw new Error(
            `INVALID_PAISE_PRICE: variant "${v.name}" dineInPricePaise must be a non-negative integer`,
          );
        }
        assertNonNegativeInt(v.takeawayPricePaise, `variant "${v.name}" takeawayPricePaise`);
        assertNonNegativeInt(v.swiggyPricePaise, `variant "${v.name}" swiggyPricePaise`);
        assertNonNegativeInt(v.zomatoPricePaise, `variant "${v.name}" zomatoPricePaise`);
      }
    }
  }
}

export interface ImportMenuOptions {
  replaceExisting?: boolean;
}

/**
 * Idempotently imports categories, add-ons, menu items, and variants into SQLite inside one transaction.
 * When options.replaceExisting is true, unreferenced categories/items/addons omitted from the payload
 * are deleted and any order-referenced historical ones are deactivated.
 */
export function importMenuFromJson(
  db: Database.Database,
  payload: MenuImportPayload,
  options?: ImportMenuOptions,
): ImportStats {
  const normalizedPayload = normalizeMenuImportPayload(payload);
  validateMenuPayload(normalizedPayload);

  const tx = db.transaction((data: MenuImportPayload): ImportStats => {
    const upsertCategory = db.prepare(`
      INSERT INTO categories (name, sort_order, is_active)
      VALUES (?, ?, 1)
      ON CONFLICT(name) DO UPDATE SET
        sort_order = excluded.sort_order,
        is_active = 1
      RETURNING id
    `);

    const upsertAddon = db.prepare(`
      INSERT INTO addons (name, price_paise, is_global, is_active, sort_order)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(name) DO UPDATE SET
        price_paise = excluded.price_paise,
        is_global = excluded.is_global,
        is_active = 1,
        sort_order = excluded.sort_order
      RETURNING id
    `);

    const selectAddonByName = db.prepare(`SELECT id FROM addons WHERE name = ?`);

    const upsertMenuItem = db.prepare(`
      INSERT INTO menu_items (
        category_id, name, short_code, has_variants,
        dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
        is_available, is_veg, photo_path, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(category_id, name) DO UPDATE SET
        short_code = excluded.short_code,
        has_variants = excluded.has_variants,
        dine_in_price_paise = excluded.dine_in_price_paise,
        takeaway_price_paise = excluded.takeaway_price_paise,
        swiggy_price_paise = excluded.swiggy_price_paise,
        zomato_price_paise = excluded.zomato_price_paise,
        is_available = excluded.is_available,
        is_veg = CASE WHEN ? = 1 THEN excluded.is_veg ELSE menu_items.is_veg END,
        photo_path = COALESCE(excluded.photo_path, menu_items.photo_path),
        sort_order = excluded.sort_order
      RETURNING id
    `);

    const upsertVariant = db.prepare(`
      INSERT INTO menu_item_variants (
        menu_item_id, name,
        dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
        sort_order, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(menu_item_id, name) DO UPDATE SET
        dine_in_price_paise = excluded.dine_in_price_paise,
        takeaway_price_paise = excluded.takeaway_price_paise,
        swiggy_price_paise = excluded.swiggy_price_paise,
        zomato_price_paise = excluded.zomato_price_paise,
        sort_order = excluded.sort_order,
        is_active = 1
    `);

    const deactivateItemVariants = db.prepare(
      `UPDATE menu_item_variants SET is_active = 0 WHERE menu_item_id = ?`,
    );
    const deleteItemAddons = db.prepare(`DELETE FROM menu_item_addons WHERE menu_item_id = ?`);
    const insertItemAddon = db.prepare(
      `INSERT OR IGNORE INTO menu_item_addons (menu_item_id, addon_id) VALUES (?, ?)`,
    );

    const categoryIdByName = new Map<string, number>();
    let nextCategoryOrder = 1;

    for (const cat of data.categories ?? []) {
      const name = cat.name.trim();
      const sortOrder = cat.sortOrder ?? nextCategoryOrder;
      nextCategoryOrder = Math.max(nextCategoryOrder, sortOrder + 1);
      const row = upsertCategory.get(name, sortOrder) as { id: number };
      categoryIdByName.set(name, row.id);
    }

    const addonIdByName = new Map<string, number>();
    let addonsCount = 0;

    for (let i = 0; i < (data.addons ?? []).length; i += 1) {
      const addon = data.addons![i];
      const name = addon.name.trim();
      const row = upsertAddon.get(
        name,
        addon.pricePaise,
        addon.isGlobal ? 1 : 0,
        addon.sortOrder ?? i + 1,
      ) as { id: number };
      addonIdByName.set(name, row.id);
      addonsCount += 1;
    }

    let itemsCount = 0;
    let variantsCount = 0;
    const importedItemIds = new Set<number>();

    for (let idx = 0; idx < data.items.length; idx += 1) {
      const entry = data.items[idx];
      const catName = entry.category.trim();
      let categoryId = categoryIdByName.get(catName);
      if (categoryId === undefined) {
        const row = upsertCategory.get(catName, nextCategoryOrder) as { id: number };
        nextCategoryOrder += 1;
        categoryId = row.id;
        categoryIdByName.set(catName, categoryId);
      }

      const dineIn = entry.dineInPricePaise;
      const takeaway = entry.takeawayPricePaise ?? dineIn;
      const swiggy = entry.swiggyPricePaise ?? takeaway;
      const zomato = entry.zomatoPricePaise ?? swiggy;
      const variants = entry.variants ?? [];
      const hasVariants = variants.length > 0 ? 1 : 0;

      const itemRow = upsertMenuItem.get(
        categoryId,
        entry.name.trim(),
        entry.shortCode ?? null,
        hasVariants,
        dineIn,
        takeaway,
        swiggy,
        zomato,
        entry.isAvailable === false ? 0 : 1,
        entry.isVeg === false ? 0 : 1,
        entry.photoPath?.trim() ? entry.photoPath.trim() : null,
        entry.sortOrder ?? idx + 1,
        entry.isVeg !== undefined ? 1 : 0,
      ) as { id: number };
      importedItemIds.add(itemRow.id);
      itemsCount += 1;

      // Deactivate omitted variants on re-import; active variants are re-enabled by upsertVariant below.
      deactivateItemVariants.run(itemRow.id);

      for (let vIdx = 0; vIdx < variants.length; vIdx += 1) {
        const v = variants[vIdx];
        const vDine = v.dineInPricePaise;
        const vTakeaway = v.takeawayPricePaise ?? vDine;
        const vSwiggy = v.swiggyPricePaise ?? vTakeaway;
        const vZomato = v.zomatoPricePaise ?? vSwiggy;
        upsertVariant.run(
          itemRow.id,
          v.name.trim(),
          vDine,
          vTakeaway,
          vSwiggy,
          vZomato,
          v.sortOrder ?? vIdx + 1,
        );
        variantsCount += 1;
      }

      if (entry.addonNames !== undefined) {
        deleteItemAddons.run(itemRow.id);
        for (const rawAddonName of entry.addonNames) {
          const addonName = rawAddonName.trim();
          if (!addonName) continue;
          let addonId = addonIdByName.get(addonName);
          if (addonId === undefined) {
            const existing = selectAddonByName.get(addonName) as { id: number } | undefined;
            if (!existing) {
              throw new Error(`Unknown addon "${addonName}" referenced by item "${entry.name}"`);
            }
            addonId = existing.id;
            addonIdByName.set(addonName, addonId);
          }
          insertItemAddon.run(itemRow.id, addonId);
        }
      }
    }

    if (options?.replaceExisting) {
      const keepItemIds = importedItemIds.size > 0 ? Array.from(importedItemIds) : [-1];
      const keepItemPlaceholders = keepItemIds.map(() => '?').join(', ');

      db.prepare(
        `DELETE FROM menu_items
         WHERE id NOT IN (${keepItemPlaceholders})
           AND id NOT IN (SELECT DISTINCT menu_item_id FROM order_items)`,
      ).run(...keepItemIds);
      db.prepare(`UPDATE menu_items SET is_available = 0 WHERE id NOT IN (${keepItemPlaceholders})`).run(
        ...keepItemIds,
      );

      const keepAddonIds = addonIdByName.size > 0 ? Array.from(addonIdByName.values()) : [-1];
      const keepAddonPlaceholders = keepAddonIds.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM menu_item_addons
         WHERE addon_id NOT IN (${keepAddonPlaceholders})`,
      ).run(...keepAddonIds);
      db.prepare(
        `DELETE FROM addons
         WHERE id NOT IN (${keepAddonPlaceholders})
           AND id NOT IN (SELECT DISTINCT addon_id FROM order_item_addons)`,
      ).run(...keepAddonIds);
      db.prepare(`UPDATE addons SET is_active = 0 WHERE id NOT IN (${keepAddonPlaceholders})`).run(
        ...keepAddonIds,
      );

      const keepCatIds = categoryIdByName.size > 0 ? Array.from(categoryIdByName.values()) : [-1];
      const keepCatPlaceholders = keepCatIds.map(() => '?').join(', ');
      db.prepare(
        `DELETE FROM categories
         WHERE id NOT IN (${keepCatPlaceholders})
           AND id NOT IN (SELECT DISTINCT category_id FROM menu_items)`,
      ).run(...keepCatIds);
      db.prepare(`UPDATE categories SET is_active = 0 WHERE id NOT IN (${keepCatPlaceholders})`).run(
        ...keepCatIds,
      );
    }

    return {
      categoriesCount: categoryIdByName.size,
      itemsCount,
      variantsCount,
      addonsCount,
    };
  });

  return tx(normalizedPayload);
}

function parseCsvRows(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }

  return rows;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`Invalid integer paise value in CSV: "${raw}"`);
  }
  return num;
}

function parseOptionalBool(raw: string | undefined): boolean | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'non-veg' || norm === 'nonveg') {
    return false;
  }
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'veg') {
    return true;
  }
  throw new Error(`Invalid boolean is_veg value in CSV: "${raw}"`);
}

/**
 * Parses a menu CSV string and delegates idempotent upsert to importMenuFromJson.
 */
export function importMenuFromCsv(db: Database.Database, csvText: string): ImportStats {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    return { categoriesCount: 0, itemsCount: 0, variantsCount: 0, addonsCount: 0 };
  }

  const headers = rows[0].map((h) => h.toLowerCase());
  const col = (name: string): number => headers.indexOf(name);

  const catIdx = col('category');
  const nameIdx = col('name');
  const dineInIdx = col('dine_in_price_paise');
  if (catIdx < 0 || nameIdx < 0 || dineInIdx < 0) {
    throw new Error('CSV must include category, name, and dine_in_price_paise headers');
  }

  const shortCodeIdx = col('short_code');
  const takeawayIdx = col('takeaway_price_paise');
  const swiggyIdx = col('swiggy_price_paise');
  const zomatoIdx = col('zomato_price_paise');
  const isVegIdx = col('is_veg');
  const photoPathIdx = col('photo_path');
  const variantIdx = col('variant_name');
  const addonsIdx = col('addon_names') >= 0 ? col('addon_names') : col('addons');

  const itemsMap = new Map<string, MenuImportItemPayload>();

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const category = (r[catIdx] ?? '').trim();
    const name = (r[nameIdx] ?? '').trim();
    const dineIn = parseOptionalInt(r[dineInIdx]);
    if (!category || !name || dineIn === undefined) {
      throw new Error(`Row ${i + 1} is missing required category, name, or dine_in_price_paise`);
    }

    const takeaway = takeawayIdx >= 0 ? parseOptionalInt(r[takeawayIdx]) : undefined;
    const swiggy = swiggyIdx >= 0 ? parseOptionalInt(r[swiggyIdx]) : undefined;
    const zomato = zomatoIdx >= 0 ? parseOptionalInt(r[zomatoIdx]) : undefined;
    const isVeg = isVegIdx >= 0 ? parseOptionalBool(r[isVegIdx]) : undefined;
    const photoPath =
      photoPathIdx >= 0 && r[photoPathIdx]?.trim() ? r[photoPathIdx].trim() : undefined;
    const shortCode = shortCodeIdx >= 0 && r[shortCodeIdx] ? r[shortCodeIdx] : null;
    const variantName = variantIdx >= 0 ? (r[variantIdx] ?? '').trim() : '';
    const addonList =
      addonsIdx >= 0 && r[addonsIdx]
        ? r[addonsIdx]
            .split(/[;|]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    const key = `${category}\u0000${name}`;
    let existing = itemsMap.get(key);
    if (!existing) {
      existing = {
        category,
        name,
        shortCode,
        dineInPricePaise: dineIn,
        takeawayPricePaise: takeaway,
        swiggyPricePaise: swiggy,
        zomatoPricePaise: zomato,
        isVeg,
        photoPath,
        addonNames: addonList,
        variants: variantName ? [] : undefined,
      };
      itemsMap.set(key, existing);
    } else {
      if (isVeg !== undefined) {
        existing.isVeg = isVeg;
      }
      if (photoPath !== undefined) {
        existing.photoPath = photoPath;
      }
      if (addonList && addonList.length > 0) {
        const merged = new Set([...(existing.addonNames ?? []), ...addonList]);
        existing.addonNames = Array.from(merged);
      }
    }

    if (variantName) {
      existing.variants ??= [];
      existing.variants.push({
        name: variantName,
        dineInPricePaise: dineIn,
        takeawayPricePaise: takeaway,
        swiggyPricePaise: swiggy,
        zomatoPricePaise: zomato,
      });
    }
  }

  return importMenuFromJson(db, {
    items: Array.from(itemsMap.values()),
  });
}

export interface SeedDefaultsOptions {
  userDataDir?: string;
  resourcesDir?: string;
}

function resolveDefaultResourcesDir(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../resources'),
    path.resolve(__dirname, '../../../resources'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

function seedBundledAssets(
  db: Database.Database,
  userDataDir: string,
  resourcesDir: string,
  isFreshMenuSeed: boolean,
): void {
  const resolvedUserData = path.resolve(userDataDir);
  const resolvedResources = path.resolve(resourcesDir);
  if (!fs.existsSync(resolvedResources)) {
    return;
  }

  fs.mkdirSync(resolvedUserData, { recursive: true });

  const logoRow = db
    .prepare(`SELECT value FROM settings WHERE key = 'logo_path'`)
    .get() as { value: string } | undefined;
  const currentLogoPath = logoRow?.value?.trim() ?? '';
  const bundledBmpPath = path.join(resolvedResources, 'retro-receipt-logo.bmp');
  const destBmpPath = path.join(resolvedUserData, 'retro-receipt-logo.bmp');

  if (!currentLogoPath && fs.existsSync(bundledBmpPath)) {
    const shouldSeedLogo = isFreshMenuSeed || !fs.existsSync(destBmpPath);
    if (shouldSeedLogo) {
      if (!fs.existsSync(destBmpPath)) {
        fs.copyFileSync(bundledBmpPath, destBmpPath);
      }
      db.prepare(
        `INSERT INTO settings (key, value) VALUES ('logo_path', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(destBmpPath);
    }
  }

  const seedPhotosDir = path.join(resolvedResources, 'seed-photos');
  if (!fs.existsSync(seedPhotosDir)) {
    return;
  }

  const existingPhotoCount = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE photo_path IS NOT NULL AND TRIM(photo_path) != ''`).get() as {
      cnt: number;
    }
  ).cnt;

  if (!isFreshMenuSeed && existingPhotoCount > 0) {
    return;
  }

  const itemsMissingPhotos = db
    .prepare(
      `SELECT id, short_code
       FROM menu_items
       WHERE (photo_path IS NULL OR TRIM(photo_path) = '')
         AND short_code IS NOT NULL
         AND TRIM(short_code) != ''`,
    )
    .all() as Array<{ id: number; short_code: string }>;

  if (itemsMissingPhotos.length === 0) {
    return;
  }

  const menuPhotosDir = path.join(resolvedUserData, 'menu-photos');
  fs.mkdirSync(menuPhotosDir, { recursive: true });

  const updates: Array<{ id: number; mediaUrl: string }> = [];
  for (const item of itemsMissingPhotos) {
    const srcPhoto = path.join(seedPhotosDir, `${item.short_code}.png`);
    if (!fs.existsSync(srcPhoto)) {
      continue;
    }
    const fileName = `item-${item.id}-${item.short_code}.png`;
    const destPhoto = path.join(menuPhotosDir, fileName);
    if (!fs.existsSync(destPhoto)) {
      fs.copyFileSync(srcPhoto, destPhoto);
    }
    updates.push({
      id: item.id,
      mediaUrl: `retro-media://menu-photos/${encodeURIComponent(fileName)}`,
    });
  }

  if (updates.length > 0) {
    const updatePhoto = db.prepare(`UPDATE menu_items SET photo_path = ? WHERE id = ?`);
    const applyUpdates = db.transaction((rows: Array<{ id: number; mediaUrl: string }>) => {
      for (const row of rows) {
        updatePhoto.run(row.mediaUrl, row.id);
      }
    });
    applyUpdates(updates);
  }
}

/**
 * Seeds default settings, Owner ('1234') and Cashier ('0000') accounts,
 * the 16-category/98-item menu, and sample inventory items when empty.
 * When userDataDir is supplied, also copies bundled receipt logo and seed menu photos on fresh seed.
 */
export function seedDefaultsIfEmpty(db: Database.Database, options?: SeedDefaultsOptions): void {
  let isFreshMenuSeed = false;
  const tx = db.transaction(() => {
    const insertSetting = db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      insertSetting.run(key, value);
    }

    const staffCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM staff_users`).get() as { cnt: number }).cnt;
    if (staffCount === 0) {
      const insertStaff = db.prepare(
        `INSERT INTO staff_users (name, role, pin_hash, is_active) VALUES (?, ?, ?, 1)`,
      );
      insertStaff.run('Owner', 'OWNER', hashPin('1234'));
      insertStaff.run('Cashier', 'CASHIER', hashPin('0000'));
    }

    const categoryCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM categories`).get() as { cnt: number }).cnt;
    if (categoryCount === 0) {
      importMenuFromJson(db, DEFAULT_RETRO_MENU);
      isFreshMenuSeed = true;
    } else {
      // Auto-upgrade untouched legacy sample menu on existing local DBs when zero orders exist
      const orderCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM orders`).get() as { cnt: number }).cnt;
      const hasLegacySample = Boolean(
        db.prepare(`SELECT 1 FROM menu_items WHERE name = 'Espresso Single Shot'`).get(),
      );
      const hasOfficialSig = Boolean(
        db.prepare(`SELECT 1 FROM categories WHERE name = 'Signatures'`).get(),
      );
      if (orderCount === 0 && hasLegacySample && !hasOfficialSig) {
        importMenuFromJson(db, DEFAULT_RETRO_MENU, { replaceExisting: true });
        isFreshMenuSeed = true;
      }
    }

    const inventoryCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM inventory_items`).get() as { cnt: number }).cnt;
    if (inventoryCount === 0) {
      const insertInventory = db.prepare(`
        INSERT INTO inventory_items (
          name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, 1)
        RETURNING id
      `);
      const linkMenuItem = db.prepare(`UPDATE menu_items SET stock_item_id = ? WHERE name = ?`);

      for (const inv of DEFAULT_INVENTORY_ITEMS) {
        const row = insertInventory.get(
          inv.name,
          inv.unit,
          inv.currentQty,
          inv.unitCostPaise,
          inv.lowStockThreshold,
          inv.trackingMode,
        ) as { id: number };

        for (const menuItemName of inv.linkedMenuItemNames ?? []) {
          linkMenuItem.run(row.id, menuItemName);
        }
      }
    }
  });

  tx();

  if (options?.userDataDir) {
    const resourcesDir = options.resourcesDir ?? resolveDefaultResourcesDir();
    if (resourcesDir) {
      seedBundledAssets(db, options.userDataDir, resourcesDir, isFreshMenuSeed);
    }
  }
}
