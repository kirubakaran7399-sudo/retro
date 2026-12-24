import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  SPECIAL_99_OFFER_CATEGORY_NAME,
  SPECIAL_99_OFFER_PRICE_PAISE,
  type ImportStats,
  type InventoryUnit,
  type MenuImportItemPayload,
  type MenuImportPayload,
  type MenuImportVariantPayload,
  type RestaurantSettings,
  type TrackingMode,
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
  printer_width_mm: '80',
  gst_enabled: 'true',
  currency_symbol: 'Rs.',
  logo_path: '',
  receipt_footer: '',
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

export const MENU_SEED_VERSION = '2026-12-menu-94';

export interface Special99OfferSeedItem {
  name: string;
  shortCode: string;
  isVeg: boolean;
  variants?: string[];
}

export const SPECIAL_99_OFFER_SEED_ITEMS: Special99OfferSeedItem[] = [
  // Fried Chicken (4)
  { name: 'Chicken Popcorn (₹99)', shortCode: 'O99-CP', isVeg: false },
  { name: 'Chicken Breast (₹99)', shortCode: 'O99-CB', isVeg: false },
  { name: 'Chicken Lollipop (5 pcs) (₹99)', shortCode: 'O99-CL', isVeg: false },
  { name: 'Chicken Strips (₹99)', shortCode: 'O99-CS', isVeg: false },
  // Signatures (3)
  { name: "Lay's Chicken (₹99)", shortCode: 'O99-LC', isVeg: false },
  { name: 'Dynamite Wrap (₹99)', shortCode: 'O99-DW', isVeg: false },
  { name: 'Loaded Fries (₹99)', shortCode: 'O99-LF', isVeg: false },
  // Fried Rice & Noodles (3)
  { name: 'Egg Fried Rice (₹99)', shortCode: 'O99-ER', isVeg: false },
  { name: 'Chicken Fried Rice (₹99)', shortCode: 'O99-CR', isVeg: false },
  { name: 'Chicken Noodles (₹99)', shortCode: 'O99-CN', isVeg: false },
  // Burgers (3)
  { name: 'Fried Chicken Burger (₹99)', shortCode: 'O99-FB', isVeg: false },
  { name: 'Nashville Burger (₹99)', shortCode: 'O99-NB', isVeg: false },
  { name: 'No Bun Burger (₹99)', shortCode: 'O99-BB', isVeg: false },
  // Sandwiches (3)
  { name: 'Mexican Sandwich (₹99)', shortCode: 'O99-MS', isVeg: true },
  { name: 'Cheesy Chicken Sandwich (₹99)', shortCode: 'O99-CCS', isVeg: false },
  { name: 'Club Sandwich (₹99)', shortCode: 'O99-CLB', isVeg: false, variants: ['Veg', 'Non-Veg'] },
  // Shawarma (3)
  { name: 'Roll Shawarma (₹99)', shortCode: 'O99-RS', isVeg: false },
  { name: "Lay's Shawarma (₹99)", shortCode: 'O99-LS', isVeg: false },
  { name: 'Plate Shawarma (₹99)', shortCode: 'O99-PS', isVeg: false },
  // Waff-Wich (5)
  { name: 'Milk Chocolate Drizzle (₹99)', shortCode: 'O99-WMC', isVeg: true },
  { name: 'White Chocolate (₹99)', shortCode: 'O99-WWC', isVeg: true },
  { name: 'KitKat Crush (₹99)', shortCode: 'O99-WKK', isVeg: true },
  { name: 'Triple Chocolate (₹99)', shortCode: 'O99-WTC', isVeg: true },
  { name: 'Nutty Nutella (₹99)', shortCode: 'O99-WNT', isVeg: true },
  // Wraps (2)
  { name: 'Classic Veg Wrap (₹99)', shortCode: 'O99-VW', isVeg: true },
  { name: 'Crispy Chicken Wrap (₹99)', shortCode: 'O99-CW', isVeg: false },
];

/**
 * Safely and idempotently ensures the "Special ₹99 Offer" category (hidden by default)
 * and all 26 offer items exist at 9900 paise (Dine-In & Takeaway) without altering
 * regular menu items, existing offer item customizations, or the Owner's toggle state.
 */
export function ensureSpecial99OfferMenu(db: Database.Database): {
  categoryId: number;
  insertedItems: number;
  skippedItems: number;
} {
  const tx = db.transaction(() => {
    const existingCat = db
      .prepare(`SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`)
      .get(SPECIAL_99_OFFER_CATEGORY_NAME) as { id: number } | undefined;

    let categoryId: number;
    if (existingCat) {
      categoryId = existingCat.id;
    } else {
      const insertedCat = db
        .prepare(
          `INSERT INTO categories (name, sort_order, is_active)
           VALUES (?, 16, 0)
           RETURNING id`,
        )
        .get(SPECIAL_99_OFFER_CATEGORY_NAME) as { id: number };
      categoryId = insertedCat.id;
    }

    const findByName = db.prepare(
      `SELECT id FROM menu_items WHERE category_id = ? AND LOWER(TRIM(name)) = LOWER(?)`,
    );
    const findByShortCode = db.prepare(
      `SELECT id FROM menu_items WHERE UPPER(TRIM(short_code)) = UPPER(?)`,
    );
    const insertItem = db.prepare(
      `INSERT INTO menu_items (
         category_id, name, short_code, has_variants,
         dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
         is_available, is_veg, photo_path, sort_order
       ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 1, ?, NULL, ?)
       RETURNING id`,
    );
    const insertVariant = db.prepare(
      `INSERT OR IGNORE INTO menu_item_variants (
         menu_item_id, name,
         dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
         sort_order, is_active
       ) VALUES (?, ?, ?, ?, 0, 0, ?, 1)`,
    );

    let insertedItems = 0;
    let skippedItems = 0;

    for (let idx = 0; idx < SPECIAL_99_OFFER_SEED_ITEMS.length; idx += 1) {
      const entry = SPECIAL_99_OFFER_SEED_ITEMS[idx];
      const existingByName = findByName.get(categoryId, entry.name) as { id: number } | undefined;
      if (existingByName) {
        if (entry.variants && entry.variants.length > 0) {
          const findVariantCaseInsensitive = db.prepare(
            `SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND LOWER(TRIM(name)) = LOWER(?)`,
          );
          for (let vIdx = 0; vIdx < entry.variants.length; vIdx += 1) {
            const vName = entry.variants[vIdx];
            if (!findVariantCaseInsensitive.get(existingByName.id, vName)) {
              insertVariant.run(
                existingByName.id,
                vName,
                SPECIAL_99_OFFER_PRICE_PAISE,
                SPECIAL_99_OFFER_PRICE_PAISE,
                vIdx + 1,
              );
            }
          }
        }
        skippedItems += 1;
        continue;
      }

      const shortCodeClash = findByShortCode.get(entry.shortCode) as { id: number } | undefined;
      const safeShortCode = shortCodeClash ? null : entry.shortCode;
      const hasVariants = entry.variants && entry.variants.length > 0 ? 1 : 0;

      const inserted = insertItem.get(
        categoryId,
        entry.name,
        safeShortCode,
        hasVariants,
        SPECIAL_99_OFFER_PRICE_PAISE,
        SPECIAL_99_OFFER_PRICE_PAISE,
        entry.isVeg ? 1 : 0,
        idx + 1,
      ) as { id: number };

      if (entry.variants && entry.variants.length > 0) {
        for (let vIdx = 0; vIdx < entry.variants.length; vIdx += 1) {
          insertVariant.run(
            inserted.id,
            entry.variants[vIdx],
            SPECIAL_99_OFFER_PRICE_PAISE,
            SPECIAL_99_OFFER_PRICE_PAISE,
            vIdx + 1,
          );
        }
      }

      insertedItems += 1;
    }

    return { categoryId, insertedItems, skippedItems };
  });

  return tx();
}

function nullToUndefined<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

function normalizeShortCode(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : null;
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
          shortCode: normalizeShortCode(e.shortCode ?? e.short_code),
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
    const selectCategoryByName = db.prepare(
      `SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`,
    );
    const updateCategory = db.prepare(
      `UPDATE categories SET name = ?, sort_order = ?, is_active = 1 WHERE id = ?`,
    );
    const insertCategory = db.prepare(
      `INSERT INTO categories (name, sort_order, is_active) VALUES (?, ?, 1) RETURNING id`,
    );

    const selectAddonByName = db.prepare(
      `SELECT id FROM addons WHERE LOWER(TRIM(name)) = LOWER(?)`,
    );
    const updateAddon = db.prepare(
      `UPDATE addons
       SET name = ?, price_paise = ?, is_global = ?, is_active = 1, sort_order = ?
       WHERE id = ?`,
    );
    const insertAddon = db.prepare(
      `INSERT INTO addons (name, price_paise, is_global, is_active, sort_order)
       VALUES (?, ?, ?, 1, ?)
       RETURNING id`,
    );

    const selectMenuItemByCategoryAndName = db.prepare(
      `SELECT id FROM menu_items WHERE category_id = ? AND LOWER(TRIM(name)) = LOWER(?)`,
    );
    const updateMenuItem = db.prepare(`
      UPDATE menu_items SET
        name = ?,
        short_code = ?,
        has_variants = ?,
        dine_in_price_paise = ?,
        takeaway_price_paise = ?,
        swiggy_price_paise = ?,
        zomato_price_paise = ?,
        is_available = ?,
        is_veg = CASE WHEN ? = 1 THEN ? ELSE is_veg END,
        photo_path = COALESCE(?, photo_path),
        sort_order = ?
      WHERE id = ?
    `);
    const insertMenuItem = db.prepare(`
      INSERT INTO menu_items (
        category_id, name, short_code, has_variants,
        dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
        is_available, is_veg, photo_path, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `);

    const selectVariantByItemAndName = db.prepare(
      `SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND LOWER(TRIM(name)) = LOWER(?)`,
    );
    const updateVariant = db.prepare(`
      UPDATE menu_item_variants SET
        name = ?,
        dine_in_price_paise = ?,
        takeaway_price_paise = ?,
        swiggy_price_paise = ?,
        zomato_price_paise = ?,
        sort_order = ?,
        is_active = 1
      WHERE id = ?
    `);
    const insertVariant = db.prepare(`
      INSERT INTO menu_item_variants (
        menu_item_id, name,
        dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise,
        sort_order, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `);

    const deactivateItemVariants = db.prepare(
      `UPDATE menu_item_variants SET is_active = 0 WHERE menu_item_id = ?`,
    );
    const deleteItemAddons = db.prepare(`DELETE FROM menu_item_addons WHERE menu_item_id = ?`);
    const insertItemAddon = db.prepare(
      `INSERT OR IGNORE INTO menu_item_addons (menu_item_id, addon_id) VALUES (?, ?)`,
    );

    const upsertCategoryRecord = (name: string, sortOrder: number): number => {
      const existing = selectCategoryByName.get(name) as { id: number } | undefined;
      if (existing) {
        updateCategory.run(name, sortOrder, existing.id);
        return existing.id;
      }
      const inserted = insertCategory.get(name, sortOrder) as { id: number };
      return inserted.id;
    };

    const categoryIdByName = new Map<string, number>();
    let nextCategoryOrder = 1;

    for (const cat of data.categories ?? []) {
      const name = cat.name.trim();
      const sortOrder = cat.sortOrder ?? nextCategoryOrder;
      nextCategoryOrder = Math.max(nextCategoryOrder, sortOrder + 1);
      const id = upsertCategoryRecord(name, sortOrder);
      categoryIdByName.set(name.toLowerCase(), id);
    }

    const addonIdByName = new Map<string, number>();
    let addonsCount = 0;

    for (let i = 0; i < (data.addons ?? []).length; i += 1) {
      const addon = data.addons![i];
      const name = addon.name.trim();
      const sortOrder = addon.sortOrder ?? i + 1;
      const isGlobal = addon.isGlobal ? 1 : 0;
      const existing = selectAddonByName.get(name) as { id: number } | undefined;
      let addonId: number;
      if (existing) {
        updateAddon.run(name, addon.pricePaise, isGlobal, sortOrder, existing.id);
        addonId = existing.id;
      } else {
        const inserted = insertAddon.get(name, addon.pricePaise, isGlobal, sortOrder) as { id: number };
        addonId = inserted.id;
      }
      addonIdByName.set(name.toLowerCase(), addonId);
      addonsCount += 1;
    }

    let itemsCount = 0;
    let variantsCount = 0;
    const importedItemIds = new Set<number>();

    for (let idx = 0; idx < data.items.length; idx += 1) {
      const entry = data.items[idx];
      const catName = entry.category.trim();
      const catKey = catName.toLowerCase();
      let categoryId = categoryIdByName.get(catKey);
      if (categoryId === undefined) {
        categoryId = upsertCategoryRecord(catName, nextCategoryOrder);
        nextCategoryOrder += 1;
        categoryIdByName.set(catKey, categoryId);
      }

      const dineIn = entry.dineInPricePaise;
      const takeaway = entry.takeawayPricePaise ?? dineIn;
      const swiggy = entry.swiggyPricePaise ?? takeaway;
      const zomato = entry.zomatoPricePaise ?? swiggy;
      const variants = entry.variants ?? [];
      const hasVariants = variants.length > 0 ? 1 : 0;
      const itemName = entry.name.trim();
      const shortCode = normalizeShortCode(entry.shortCode) ?? null;
      const isAvailable = entry.isAvailable === false ? 0 : 1;
      const isVegFlag = entry.isVeg === false ? 0 : 1;
      const hasIsVeg = entry.isVeg !== undefined ? 1 : 0;
      const photoPath = entry.photoPath?.trim() ? entry.photoPath.trim() : null;
      const sortOrder = entry.sortOrder ?? idx + 1;

      const existingItem = selectMenuItemByCategoryAndName.get(categoryId, itemName) as
        | { id: number }
        | undefined;
      let itemId: number;
      if (existingItem) {
        updateMenuItem.run(
          itemName,
          shortCode,
          hasVariants,
          dineIn,
          takeaway,
          swiggy,
          zomato,
          isAvailable,
          hasIsVeg,
          isVegFlag,
          photoPath,
          sortOrder,
          existingItem.id,
        );
        itemId = existingItem.id;
      } else {
        const inserted = insertMenuItem.get(
          categoryId,
          itemName,
          shortCode,
          hasVariants,
          dineIn,
          takeaway,
          swiggy,
          zomato,
          isAvailable,
          isVegFlag,
          photoPath,
          sortOrder,
        ) as { id: number };
        itemId = inserted.id;
      }

      importedItemIds.add(itemId);
      itemsCount += 1;

      // Deactivate omitted variants on re-import; active variants are re-enabled below.
      deactivateItemVariants.run(itemId);

      for (let vIdx = 0; vIdx < variants.length; vIdx += 1) {
        const v = variants[vIdx];
        const vName = v.name.trim();
        const vDine = v.dineInPricePaise;
        const vTakeaway = v.takeawayPricePaise ?? vDine;
        const vSwiggy = v.swiggyPricePaise ?? vTakeaway;
        const vZomato = v.zomatoPricePaise ?? vSwiggy;
        const vSort = v.sortOrder ?? vIdx + 1;
        const existingVariant = selectVariantByItemAndName.get(itemId, vName) as
          | { id: number }
          | undefined;
        if (existingVariant) {
          updateVariant.run(vName, vDine, vTakeaway, vSwiggy, vZomato, vSort, existingVariant.id);
        } else {
          insertVariant.run(itemId, vName, vDine, vTakeaway, vSwiggy, vZomato, vSort);
        }
        variantsCount += 1;
      }

      if (entry.addonNames !== undefined) {
        deleteItemAddons.run(itemId);
        for (const rawAddonName of entry.addonNames) {
          const addonName = rawAddonName.trim();
          if (!addonName) continue;
          const addonKey = addonName.toLowerCase();
          let addonId = addonIdByName.get(addonKey);
          if (addonId === undefined) {
            const existing = selectAddonByName.get(addonName) as { id: number } | undefined;
            if (!existing) {
              throw new Error(`Unknown addon "${addonName}" referenced by item "${entry.name}"`);
            }
            addonId = existing.id;
            addonIdByName.set(addonKey, addonId);
          }
          insertItemAddon.run(itemId, addonId);
        }
      }
    }

    const importedCategoriesCount = categoryIdByName.size;
    if (options?.replaceExisting) {
      // Preserve the dedicated Special ₹99 Offer category/items during regular menu imports & upgrades.
      const offerKey = SPECIAL_99_OFFER_CATEGORY_NAME.toLowerCase();
      if (!categoryIdByName.has(offerKey)) {
        const offerCat = db
          .prepare(`SELECT id FROM categories WHERE LOWER(TRIM(name)) = LOWER(?)`)
          .get(SPECIAL_99_OFFER_CATEGORY_NAME) as { id: number } | undefined;
        if (offerCat) {
          categoryIdByName.set(offerKey, offerCat.id);
          const offerItems = db
            .prepare(`SELECT id FROM menu_items WHERE category_id = ?`)
            .all(offerCat.id) as Array<{ id: number }>;
          for (const row of offerItems) {
            importedItemIds.add(row.id);
          }
        }
      }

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
      categoriesCount: importedCategoriesCount,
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
    const shortCode = normalizeShortCode(shortCodeIdx >= 0 ? r[shortCodeIdx] : undefined) ?? null;
    const variantName = variantIdx >= 0 ? (r[variantIdx] ?? '').trim() : '';
    const addonList =
      addonsIdx >= 0 && r[addonsIdx]
        ? r[addonsIdx]
            .split(/[;|]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    const key = `${category.toLowerCase()}::${name.toLowerCase()}`;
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
      if (!existing.shortCode && shortCode) {
        existing.shortCode = shortCode;
      }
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
  } else if (
    currentLogoPath &&
    path.resolve(currentLogoPath) === path.resolve(destBmpPath) &&
    fs.existsSync(destBmpPath) &&
    fs.existsSync(bundledBmpPath)
  ) {
    // One-time upgrade of the exact legacy 280x280 seeded BMP; leaves custom or removed logos untouched.
    const LEGACY_RECEIPT_LOGO_SHA256 =
      '7862256621103a15dee96230225b9c20a4b0a83567fca16d81c9b97325539cee';
    try {
      const currentHash = createHash('sha256').update(fs.readFileSync(destBmpPath)).digest('hex');
      if (currentHash === LEGACY_RECEIPT_LOGO_SHA256) {
        fs.copyFileSync(bundledBmpPath, destBmpPath);
      }
    } catch {
      // Non-fatal if file is momentarily locked; retry on next launch.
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
 * the 15-category/94-item menu, and sample inventory items when empty.
 * When userDataDir is supplied, also copies bundled receipt logo and seed menu photos on fresh seed.
 */
export function seedDefaultsIfEmpty(db: Database.Database, options?: SeedDefaultsOptions): void {
  let isFreshMenuSeed = false;
  const tx = db.transaction(() => {
    const insertSetting = db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`);
    const upsertSetting = db.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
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
      upsertSetting.run('menu_seed_version', MENU_SEED_VERSION);
      isFreshMenuSeed = true;
    } else {
      const seedVersionRow = db
        .prepare(`SELECT value FROM settings WHERE key = 'menu_seed_version'`)
        .get() as { value: string } | undefined;

      if (seedVersionRow?.value !== MENU_SEED_VERSION) {
        const preservedByShortCode = new Map<
          string,
          { photoPath: string | null; stockItemId: number | null }
        >();
        const existingItems = db
          .prepare(
            `SELECT UPPER(TRIM(short_code)) AS code, photo_path, stock_item_id
             FROM menu_items
             WHERE short_code IS NOT NULL AND TRIM(short_code) != ''`,
          )
          .all() as Array<{
            code: string;
            photo_path: string | null;
            stock_item_id: number | null;
          }>;

        for (const row of existingItems) {
          const photoPath = row.photo_path?.trim() ? row.photo_path.trim() : null;
          const stockItemId = row.stock_item_id ?? null;
          if (photoPath !== null || stockItemId !== null) {
            preservedByShortCode.set(row.code, { photoPath, stockItemId });
          }
        }

        importMenuFromJson(db, DEFAULT_RETRO_MENU, { replaceExisting: true });

        if (preservedByShortCode.size > 0) {
          const restoreStmt = db.prepare(
            `UPDATE menu_items
             SET photo_path = COALESCE(?, photo_path),
                 stock_item_id = COALESCE(?, stock_item_id)
             WHERE UPPER(TRIM(short_code)) = ?
               AND is_available = 1`,
          );
          for (const [code, saved] of preservedByShortCode) {
            restoreStmt.run(saved.photoPath, saved.stockItemId, code);
          }
        }

        upsertSetting.run('menu_seed_version', MENU_SEED_VERSION);
        isFreshMenuSeed = true;
      }
    }

    ensureSpecial99OfferMenu(db);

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
