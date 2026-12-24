import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import {
  SPECIAL_99_OFFER_CATEGORY_NAME,
  SPECIAL_99_OFFER_PRICE_PAISE,
  type MenuImportPayload,
} from '@retro/shared';
import { openDatabase } from '../db/connection';
import { hashPin, verifyPinHash } from '../db/pinCrypto';
import {
  DEFAULT_RETRO_MENU,
  ensureSpecial99OfferMenu,
  importMenuFromCsv,
  importMenuFromJson,
  MENU_SEED_VERSION,
  seedDefaultsIfEmpty,
  SPECIAL_99_OFFER_SEED_ITEMS,
} from '../db/seed';
import { settleOrder } from '../services/orderService';
import {
  countRecentOrders,
  getCatalog,
  getMenuPhotoDataUrl,
  getOrderById,
  getSpecial99OfferStatus,
  listRecentOrders,
  removeMenuItemPhoto,
  setSpecial99OfferActive,
  toggleMenuItemAvailability,
  updateRestaurantSettings,
  uploadMenuItemPhoto,
  upsertAddon,
  upsertCategory,
  upsertMenuItem,
  upsertMenuItemVariant,
} from '../services/posQueryService';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pos-db-'));
  tempDirs.push(dir);
  return path.join(dir, 'pos.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('openDatabase & schema', () => {
  it('enforces WAL mode, foreign_keys=ON, busy_timeout=5000, and creates all 18 tables + indexes', () => {
    const dbPath = createTempDbPath();
    const db = openDatabase(dbPath);

    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);

      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all() as Array<{ name: string }>;

      const tableNames = tables.map((t) => t.name);
      const expectedTables = [
        'addons',
        'categories',
        'counters',
        'credit_notes',
        'customers',
        'inventory_items',
        'kots',
        'menu_item_addons',
        'menu_item_variants',
        'menu_items',
        'order_item_addons',
        'order_items',
        'orders',
        'payments',
        'settings',
        'staff_users',
        'stock_movements',
        'whatsapp_outbox',
      ];
      expect(tableNames).toEqual(expectedTables);

      const indexes = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>;
      const indexNames = indexes.map((i) => i.name);
      expect(indexNames).toContain('idx_orders_business_date_status');
      expect(indexNames).toContain('idx_orders_channel');
      expect(indexNames).toContain('idx_whatsapp_outbox_status_retry');

      // Foreign key constraint enforcement check
      expect(() => {
        db.prepare(
          `INSERT INTO menu_items (category_id, name, dine_in_price_paise) VALUES (9999, 'Invalid', 1000)`,
        ).run();
      }).toThrow();
    } finally {
      db.close();
    }

    // Idempotent reopen on same file
    const reopened = openDatabase(dbPath);
    try {
      expect(reopened.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(reopened.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally {
      reopened.close();
    }
  });
});

describe('pinCrypto', () => {
  it('hashes PINs with random salt and verifies securely', () => {
    const h1 = hashPin('1234');
    const h2 = hashPin('1234');
    expect(h1).not.toBe(h2);
    expect(verifyPinHash('1234', h1)).toBe(true);
    expect(verifyPinHash('1234', h2)).toBe(true);
    expect(verifyPinHash('0000', h1)).toBe(false);
    expect(verifyPinHash('1234', 'malformed-hash')).toBe(false);
  });
});

describe('seedDefaultsIfEmpty & menu importers', () => {
  it('seeds default settings, Owner/Cashier PINs, 15-category/94-item menu, and inventory idempotently', () => {
    const db = openDatabase(createTempDbPath());

    try {
      seedDefaultsIfEmpty(db);

      const settingsRows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{
        key: string;
        value: string;
      }>;
      const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));

      expect(settings.restaurant_name).toBe('THE RETRO CAFETERIA');
      expect(settings.sac_code).toBe('996331');
      expect(settings.invoice_prefix).toBe('RC');
      expect(settings.credit_note_prefix).toBe('CN');
      expect(settings.aggregator_prefix).toBe('AGG');
      expect(settings.business_day_cutoff_hour).toBe('4');
      expect(settings.printer_name).toBe('ATPOS HL-300');
      expect(settings.currency_symbol).toBe('Rs.');
      expect(settings.backup_retention_days).toBe('30');
      expect(Object.keys(settings)).toEqual(
        expect.arrayContaining([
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
        ]),
      );

      const users = db
        .prepare(`SELECT id, name, role, pin_hash, is_active FROM staff_users ORDER BY id`)
        .all() as Array<{ id: number; name: string; role: string; pin_hash: string; is_active: number }>;
      expect(users).toHaveLength(2);
      expect(users[0].name).toBe('Owner');
      expect(users[0].role).toBe('OWNER');
      expect(verifyPinHash('1234', users[0].pin_hash)).toBe(true);
      expect(users[1].name).toBe('Cashier');
      expect(users[1].role).toBe('CASHIER');
      expect(verifyPinHash('0000', users[1].pin_hash)).toBe(true);

      const categoryCount = (db.prepare(`SELECT COUNT(*) AS c FROM categories`).get() as { c: number }).c;
      const itemCount = (db.prepare(`SELECT COUNT(*) AS c FROM menu_items`).get() as { c: number }).c;
      expect(categoryCount).toBe(16);
      expect(itemCount).toBe(120);
      expect(settings.menu_seed_version).toBe(MENU_SEED_VERSION);

      const sigItem = db
        .prepare(`SELECT name, short_code, dine_in_price_paise FROM menu_items WHERE name = ?`)
        .get("Lay's Chicken") as { name: string; short_code: string; dine_in_price_paise: number } | undefined;
      expect(sigItem).toEqual({
        name: "Lay's Chicken",
        short_code: 'SIG-LC',
        dine_in_price_paise: 14900,
      });

      const clubSandwich = db
        .prepare(`SELECT id, has_variants FROM menu_items WHERE name = 'Club Sandwich'`)
        .get() as { id: number; has_variants: number } | undefined;
      expect(clubSandwich).toBeDefined();
      expect(clubSandwich?.has_variants).toBe(1);

      const clubVariants = db
        .prepare(`SELECT name FROM menu_item_variants WHERE menu_item_id = ? ORDER BY sort_order`)
        .all(clubSandwich!.id) as Array<{ name: string }>;
      expect(clubVariants.map((v) => v.name)).toEqual(['Veg', 'Non-Veg']);

      const extraCheese = db
        .prepare(`SELECT price_paise FROM addons WHERE name = 'Extra Cheese'`)
        .get() as { price_paise: number } | undefined;
      expect(extraCheese?.price_paise).toBe(2000);

      const iceCreamScoop = db
        .prepare(`SELECT price_paise FROM addons WHERE name = 'Add Ice Cream Scoop'`)
        .get() as { price_paise: number } | undefined;
      expect(iceCreamScoop?.price_paise).toBe(3500);

      const manualCount = (
        db.prepare(`SELECT COUNT(*) AS c FROM inventory_items WHERE tracking_mode = 'MANUAL'`).get() as {
          c: number;
        }
      ).c;
      expect(manualCount).toBeGreaterThan(0);

      // Update a setting and verify second seedDefaultsIfEmpty call is idempotent & preserves settings
      db.prepare(`UPDATE settings SET value = 'CUSTOM NAME' WHERE key = 'restaurant_name'`).run();
      seedDefaultsIfEmpty(db);
      const updatedName = (
        db.prepare(`SELECT value FROM settings WHERE key = 'restaurant_name'`).get() as { value: string }
      ).value;
      expect(updatedName).toBe('CUSTOM NAME');
      expect((db.prepare(`SELECT COUNT(*) AS c FROM categories`).get() as { c: number }).c).toBe(16);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM menu_items`).get() as { c: number }).c).toBe(120);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM staff_users`).get() as { c: number }).c).toBe(2);
    } finally {
      db.close();
    }
  });

  it('imports the 15-category / 94-item official JSON payload with variants & add-ons idempotently and replaces sample items when replaceExisting=true', () => {
    const db = openDatabase(createTempDbPath());

    try {
      // Seed an old sample item first to confirm replaceExisting removes unreferenced legacy items
      importMenuFromJson(db, {
        addons: [{ name: 'Legacy Sample Addon', pricePaise: 1000, isGlobal: true }],
        items: [{ category: 'Legacy Category', name: 'Legacy Sample Burger', dineInPricePaise: 9900 }],
      });

      const payload: MenuImportPayload = structuredClone(DEFAULT_RETRO_MENU);
      const stats1 = importMenuFromJson(db, payload, { replaceExisting: true });

      expect(stats1.categoriesCount).toBe(15);
      expect(stats1.itemsCount).toBe(94);
      expect(stats1.variantsCount).toBe(2);
      expect(stats1.addonsCount).toBe(3);

      expect(db.prepare(`SELECT id FROM menu_items WHERE name = 'Legacy Sample Burger'`).get()).toBeUndefined();
      expect(db.prepare(`SELECT id FROM categories WHERE name = 'Legacy Category'`).get()).toBeUndefined();
      expect(db.prepare(`SELECT id FROM addons WHERE name = 'Legacy Sample Addon'`).get()).toBeUndefined();

      // Modify a price and re-import to verify upsert + idempotency
      const updatedPayload: MenuImportPayload = structuredClone(DEFAULT_RETRO_MENU);
      const sandwichItem = updatedPayload.items.find((i) => i.name === 'Club Sandwich')!;
      sandwichItem.dineInPricePaise = 19900;

      const stats2 = importMenuFromJson(db, updatedPayload, { replaceExisting: true });
      expect(stats2.categoriesCount).toBe(15);
      expect(stats2.itemsCount).toBe(94);

      expect((db.prepare(`SELECT COUNT(*) AS c FROM categories`).get() as { c: number }).c).toBe(15);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM menu_items`).get() as { c: number }).c).toBe(94);

      const updatedRow = db
        .prepare(`SELECT dine_in_price_paise FROM menu_items WHERE name = 'Club Sandwich'`)
        .get() as { dine_in_price_paise: number };
      expect(updatedRow.dine_in_price_paise).toBe(19900);
    } finally {
      db.close();
    }
  });

  it('imports menu items, variants, and add-ons from CSV text', () => {
    const db = openDatabase(createTempDbPath());

    try {
      const csv = [
        'category,name,short_code,dine_in_price_paise,takeaway_price_paise,swiggy_price_paise,zomato_price_paise,variant_name,addon_names',
        'Burgers,Retro Cheese Burger,RCB,14000,15000,17500,17500,,Extra Cheese',
        'Sandwiches,Club Sandwich,CSW,16000,17000,19500,19500,Veg,Extra Cheese',
        'Sandwiches,Club Sandwich,CSW,19000,20000,22500,22500,Non-Veg,Extra Cheese',
      ].join('\n');

      // Ensure addon exists first via JSON import (or seed)
      importMenuFromJson(db, {
        addons: [{ name: 'Extra Cheese', pricePaise: 2000, isGlobal: true }],
        items: [],
      });

      const stats = importMenuFromCsv(db, csv);
      expect(stats.categoriesCount).toBe(2);
      expect(stats.itemsCount).toBe(2);
      expect(stats.variantsCount).toBe(2);

      const club = db
        .prepare(`SELECT id, has_variants FROM menu_items WHERE name = 'Club Sandwich'`)
        .get() as { id: number; has_variants: number };
      expect(club.has_variants).toBe(1);

      const variants = db
        .prepare(`SELECT name, dine_in_price_paise FROM menu_item_variants WHERE menu_item_id = ?`)
        .all(club.id) as Array<{ name: string; dine_in_price_paise: number }>;
      expect(variants).toHaveLength(2);
    } finally {
      db.close();
    }
  });

  it('strips UTF-8 BOM in CSV import, deactivates omitted variants on JSON re-import, and rejects invalid/empty payloads', () => {
    const db = openDatabase(createTempDbPath());

    try {
      // 1. UTF-8 BOM CSV import
      const bomCsv = '\uFEFFcategory,name,dine_in_price_paise\nHot Coffee,BOM Mocha,15500\n';
      const csvStats = importMenuFromCsv(db, bomCsv);
      expect(csvStats.itemsCount).toBe(1);
      const bomItem = db
        .prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE name = 'BOM Mocha'`)
        .get() as { id: number; dine_in_price_paise: number } | undefined;
      expect(bomItem?.dine_in_price_paise).toBe(15500);

      // 2. Variant deactivation on JSON re-import when updated or removed
      importMenuFromJson(db, {
        items: [
          {
            category: 'Hot Coffee',
            name: 'House Latte',
            dineInPricePaise: 12000,
            variants: [
              { name: 'Small', dineInPricePaise: 12000 },
              { name: 'Large', dineInPricePaise: 16000 },
            ],
          },
        ],
      });

      const latteRow = db
        .prepare(`SELECT id FROM menu_items WHERE name = 'House Latte'`)
        .get() as { id: number };

      // Re-import with only 'Small' -> 'Large' must be deactivated
      importMenuFromJson(db, {
        items: [
          {
            category: 'Hot Coffee',
            name: 'House Latte',
            dineInPricePaise: 12000,
            variants: [{ name: 'Small', dineInPricePaise: 12500 }],
          },
        ],
      });

      const afterUpdateVariants = db
        .prepare(`SELECT name, is_active, dine_in_price_paise FROM menu_item_variants WHERE menu_item_id = ? ORDER BY name`)
        .all(latteRow.id) as Array<{ name: string; is_active: number; dine_in_price_paise: number }>;
      expect(afterUpdateVariants).toEqual([
        { name: 'Large', is_active: 0, dine_in_price_paise: 16000 },
        { name: 'Small', is_active: 1, dine_in_price_paise: 12500 },
      ]);

      // Re-import with variants removed -> all variants deactivated, has_variants = 0
      importMenuFromJson(db, {
        items: [
          {
            category: 'Hot Coffee',
            name: 'House Latte',
            dineInPricePaise: 13000,
          },
        ],
      });
      const afterRemoveVariants = db
        .prepare(`SELECT is_active FROM menu_item_variants WHERE menu_item_id = ?`)
        .all(latteRow.id) as Array<{ is_active: number }>;
      expect(afterRemoveVariants.every((v) => v.is_active === 0)).toBe(true);
      const latteAfter = db
        .prepare(`SELECT has_variants FROM menu_items WHERE id = ?`)
        .get(latteRow.id) as { has_variants: number };
      expect(latteAfter.has_variants).toBe(0);

      // 3. Invalid / empty payloads rejected
      expect(() => importMenuFromJson(db, {} as MenuImportPayload)).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          categories: [{ name: '   ' }],
          items: [],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          addons: [{ name: '   ', pricePaise: 1000, isGlobal: true }],
          items: [],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          addons: [{ name: 'Bad Price Addon', pricePaise: -10, isGlobal: true }],
          items: [],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [{ category: '  ', name: 'Valid Item', dineInPricePaise: 1000 }],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [{ category: 'Coffee', name: '   ', dineInPricePaise: 1000 }],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [{ category: 'Coffee', name: 'Float Item', dineInPricePaise: 100.5 }],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [{ category: 'Coffee', name: 'Neg Item', dineInPricePaise: -100 }],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [
            {
              category: 'Coffee',
              name: 'Bad Variant Item',
              dineInPricePaise: 10000,
              variants: [{ name: '  ', dineInPricePaise: 10000 }],
            },
          ],
        }),
      ).toThrow();
      expect(() =>
        importMenuFromJson(db, {
          items: [
            {
              category: 'Coffee',
              name: 'Bad Variant Price',
              dineInPricePaise: 10000,
              variants: [{ name: 'Large', dineInPricePaise: -50 }],
            },
          ],
        }),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it('imports snake_case JSON payloads with nullable optional prices, allowed_addons, and variants', () => {
    const db = openDatabase(createTempDbPath());

    try {
      const snakeCasePayload = {
        restaurant: 'THE RETRO CAFETERIA',
        currency: 'INR',
        gst_rate_percent: 5,
        gst_inclusive: true,
        categories: [
          { name: 'Signatures', sort_order: 1 },
          { name: 'Waffles', sort_order: 2 },
        ],
        addons: [
          { name: 'Extra Cheese', price_paise: 2000, is_global: true, sort_order: 1 },
          { name: 'Add Ice Cream Scoop', price_paise: 3500, is_global: false, sort_order: 2 },
        ],
        items: [
          {
            category: 'Signatures',
            name: "Lay's Chicken (Signature)",
            short_code: 'SIG-LC',
            dine_in_price_paise: 14900,
            takeaway_price_paise: null,
            swiggy_price_paise: null,
            zomato_price_paise: null,
            has_variants: false,
            variants: [],
            allowed_addons: [],
            is_available: true,
            sort_order: 1,
          },
          {
            category: 'Waffles',
            name: 'Club Waffle',
            short_code: 'WAF-CW',
            dine_in_price_paise: 13900,
            takeaway_price_paise: null,
            swiggy_price_paise: null,
            zomato_price_paise: null,
            has_variants: true,
            variants: [
              { name: 'Milk', dine_in_price_paise: 13900, sort_order: 1 },
              { name: 'Dark', dine_in_price_paise: 14900, sort_order: 2 },
            ],
            allowed_addons: ['Add Ice Cream Scoop'],
            is_available: true,
            sort_order: 1,
          },
        ],
      } as unknown as MenuImportPayload;

      const stats = importMenuFromJson(db, snakeCasePayload);
      expect(stats).toEqual({
        categoriesCount: 2,
        itemsCount: 2,
        variantsCount: 2,
        addonsCount: 2,
      });

      const sig = db
        .prepare(
          `SELECT short_code, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, has_variants FROM menu_items WHERE name = ?`,
        )
        .get("Lay's Chicken (Signature)") as {
        short_code: string;
        dine_in_price_paise: number;
        takeaway_price_paise: number;
        swiggy_price_paise: number;
        zomato_price_paise: number;
        has_variants: number;
      };
      expect(sig).toEqual({
        short_code: 'SIG-LC',
        dine_in_price_paise: 14900,
        takeaway_price_paise: 14900,
        swiggy_price_paise: 14900,
        zomato_price_paise: 14900,
        has_variants: 0,
      });

      const waffle = db
        .prepare(`SELECT id, has_variants FROM menu_items WHERE name = 'Club Waffle'`)
        .get() as { id: number; has_variants: number };
      expect(waffle.has_variants).toBe(1);

      const linkedAddons = db
        .prepare(
          `SELECT a.name FROM menu_item_addons mia JOIN addons a ON a.id = mia.addon_id WHERE mia.menu_item_id = ?`,
        )
        .all(waffle.id) as Array<{ name: string }>;
      expect(linkedAddons.map((a) => a.name)).toEqual(['Add Ice Cream Scoop']);

      const waffleVariants = db
        .prepare(`SELECT name, dine_in_price_paise FROM menu_item_variants WHERE menu_item_id = ? ORDER BY sort_order`)
        .all(waffle.id) as Array<{ name: string; dine_in_price_paise: number }>;
      expect(waffleVariants).toEqual([
        { name: 'Milk', dine_in_price_paise: 13900 },
        { name: 'Dark', dine_in_price_paise: 14900 },
      ]);
    } finally {
      db.close();
    }
  });

  it('migrates legacy Phase 1 database idempotently and supports posQueryService Wave 1 rules', () => {
    const legacyPath = createTempDbPath();
    const raw = new Database(legacyPath);
    raw.exec(`
      CREATE TABLE staff_users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('OWNER', 'CASHIER')), pin_hash TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE inventory_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, unit TEXT NOT NULL CHECK (unit IN ('pcs','kg','g','L','ml')), current_qty REAL NOT NULL DEFAULT 0, unit_cost_paise INTEGER NOT NULL DEFAULT 0, low_stock_threshold REAL NOT NULL DEFAULT 0, tracking_mode TEXT NOT NULL CHECK (tracking_mode IN ('AUTO_SALE','MANUAL')), is_active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE menu_items (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL REFERENCES categories(id), name TEXT NOT NULL, short_code TEXT, has_variants INTEGER NOT NULL DEFAULT 0, dine_in_price_paise INTEGER NOT NULL DEFAULT 0, takeaway_price_paise INTEGER NOT NULL DEFAULT 0, swiggy_price_paise INTEGER NOT NULL DEFAULT 0, zomato_price_paise INTEGER NOT NULL DEFAULT 0, stock_item_id INTEGER, is_available INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), UNIQUE (category_id, name));
      CREATE TABLE menu_item_variants (id INTEGER PRIMARY KEY AUTOINCREMENT, menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE, name TEXT NOT NULL, dine_in_price_paise INTEGER NOT NULL DEFAULT 0, takeaway_price_paise INTEGER NOT NULL DEFAULT 0, swiggy_price_paise INTEGER NOT NULL DEFAULT 0, zomato_price_paise INTEGER NOT NULL DEFAULT 0, stock_item_id INTEGER, sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, UNIQUE (menu_item_id, name));
      CREATE TABLE addons (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, price_paise INTEGER NOT NULL DEFAULT 0, stock_item_id INTEGER, is_global INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE menu_item_addons (menu_item_id INTEGER NOT NULL, addon_id INTEGER NOT NULL, PRIMARY KEY (menu_item_id, addon_id));
      CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone_e164 TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL CHECK (channel IN ('DINE_IN','TAKEAWAY','SWIGGY','ZOMATO')), order_mode TEXT NOT NULL CHECK (order_mode IN ('COUNTER_PAY','TABLE_TAB','AGGREGATOR')), table_number TEXT, external_aggregator_id TEXT, status TEXT NOT NULL CHECK (status IN ('OPEN','SETTLED','VOIDED')), gst_liability TEXT NOT NULL CHECK (gst_liability IN ('RESTAURANT_5PCT','AGGREGATOR_SEC_9_5')), business_date TEXT NOT NULL, daily_token INTEGER, invoice_number TEXT UNIQUE, fy_code TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id), subtotal_paise INTEGER NOT NULL DEFAULT 0, packaging_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0, discount_approved_by_staff_id INTEGER, taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0, round_off_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL DEFAULT 0, created_by_staff_id INTEGER NOT NULL REFERENCES staff_users(id), settled_by_staff_id INTEGER, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), settled_at TEXT);
      CREATE TABLE stock_movements (id INTEGER PRIMARY KEY AUTOINCREMENT, inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id), movement_type TEXT NOT NULL CHECK (movement_type IN ('PURCHASE','SALE_DEDUCTION','WASTAGE','ADJUSTMENT','VOID_RESTORE')), qty_delta REAL NOT NULL, unit_cost_paise INTEGER NOT NULL DEFAULT 0, reference_order_id INTEGER REFERENCES orders(id), note TEXT, staff_id INTEGER NOT NULL REFERENCES staff_users(id), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, menu_item_id INTEGER NOT NULL REFERENCES menu_items(id), variant_id INTEGER, item_name_snapshot TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0), base_unit_price_paise INTEGER NOT NULL, addons_unit_total_paise INTEGER NOT NULL DEFAULT 0, unit_price_paise INTEGER NOT NULL, line_total_paise INTEGER NOT NULL, kot_printed_qty INTEGER NOT NULL DEFAULT 0, notes TEXT);
      CREATE TABLE order_item_addons (id INTEGER PRIMARY KEY AUTOINCREMENT, order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE, addon_id INTEGER NOT NULL REFERENCES addons(id), addon_name_snapshot TEXT NOT NULL, price_paise INTEGER NOT NULL, qty_per_item INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE credit_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, credit_note_number TEXT NOT NULL UNIQUE, fy_code TEXT NOT NULL, business_date TEXT NOT NULL, original_order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id), original_invoice_number TEXT NOT NULL, amount_paise INTEGER NOT NULL, taxable_paise INTEGER NOT NULL, cgst_paise INTEGER NOT NULL, sgst_paise INTEGER NOT NULL, reason TEXT NOT NULL, restore_stock INTEGER NOT NULL DEFAULT 0, approved_by_staff_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE kots (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, kot_number_daily INTEGER NOT NULL, business_date TEXT NOT NULL, kot_type TEXT NOT NULL CHECK (kot_type IN ('ORDER','CANCEL')), cancel_reason TEXT, approved_by_staff_id INTEGER, items_json TEXT NOT NULL, printed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, method TEXT NOT NULL CHECK (method IN ('CASH','UPI','AGGREGATOR_PAYOUT')), amount_paise INTEGER NOT NULL, cash_tendered_paise INTEGER, reference TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
      CREATE TABLE whatsapp_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, phone_e164 TEXT NOT NULL, pdf_path TEXT, status TEXT NOT NULL DEFAULT 'PENDING', retry_count INTEGER NOT NULL DEFAULT 0, next_retry_at TEXT, last_error TEXT, provider_message_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), sent_at TEXT);
      CREATE TABLE counters (counter_key TEXT PRIMARY KEY, last_value INTEGER NOT NULL DEFAULT 0);
    `);
    raw.close();

    const db = openDatabase(legacyPath);
    try {
      seedDefaultsIfEmpty(db);

      const catalog = getCatalog(db);
      const club = catalog.items.find((i) => i.name === 'Club Sandwich')!;
      const vegBurger = catalog.items.find((i) => i.name === 'Classic Veg Burger')!;
      expect(club.is_veg).toBe(false);
      expect(vegBurger.is_veg).toBe(true);

      // Active cashier staffId can toggle availability; bad ownerPin or unknown item fails
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      toggleMenuItemAvailability(db, vegBurger.id, false, { staffId: cashier.id });
      expect(getCatalog(db).items.find((i) => i.id === vegBurger.id)!.is_available).toBe(false);
      toggleMenuItemAvailability(db, vegBurger.id, true, { ownerPin: '1234' });
      expect(() => toggleMenuItemAvailability(db, 999999, false, { ownerPin: '1234' })).toThrow('MENU_ITEM_NOT_FOUND');
      expect(() => toggleMenuItemAvailability(db, vegBurger.id, false, { ownerPin: '0000' })).toThrow('INVALID_OWNER_PIN');

      // M1: Deactivating all variants flips has_variants = false; re-activating flips it back to true
      for (const variant of club.variants) {
        upsertMenuItemVariant(db, {
          id: variant.id,
          menuItemId: club.id,
          name: variant.name,
          dineInPricePaise: variant.dine_in_price_paise,
          isActive: false,
          ownerPin: '1234',
        });
      }
      const catalogAfter = getCatalog(db);
      const clubAfter = catalogAfter.items.find((i) => i.id === club.id)!;
      expect(clubAfter.has_variants).toBe(false);
      expect(clubAfter.variants.some((v) => !v.is_active)).toBe(true);

      upsertMenuItemVariant(db, {
        id: club.variants[0].id,
        menuItemId: club.id,
        name: club.variants[0].name,
        dineInPricePaise: club.variants[0].dine_in_price_paise,
        isActive: true,
        ownerPin: '1234',
      });
      expect(getCatalog(db).items.find((i) => i.id === club.id)!.has_variants).toBe(true);

      // Duplicate name checks on edit & blank business_day_cutoff_hour check
      expect(() =>
        upsertMenuItem(db, {
          id: vegBurger.id,
          categoryId: vegBurger.category_id,
          name: 'Fried Chicken Burger',
          dineInPricePaise: 10900,
          takeawayPricePaise: 10900,
          swiggyPricePaise: 10900,
          zomatoPricePaise: 10900,
          isAvailable: true,
          ownerPin: '1234',
        }),
      ).toThrow('MENU_ITEM_ALREADY_EXISTS');

      expect(() =>
        upsertAddon(db, {
          id: catalog.addons[0].id,
          name: catalog.addons[1].name,
          pricePaise: 2000,
          isGlobal: true,
          ownerPin: '1234',
        }),
      ).toThrow('ADDON_ALREADY_EXISTS');

      expect(() =>
        updateRestaurantSettings(db, { business_day_cutoff_hour: '   ' }, '1234'),
      ).toThrow('INVALID_CUTOFF_HOUR');

      // M6: Invalid or missing BMP logo path is rejected on settings save
      expect(() =>
        updateRestaurantSettings(db, { logo_path: path.join(path.dirname(legacyPath), 'missing-logo.bmp') }, '1234'),
      ).toThrow('INVALID_LOGO_BMP');

      // BO-m4: Non-variant menu item with 0 across all 4 channel prices is rejected
      expect(() =>
        upsertMenuItem(db, {
          categoryId: vegBurger.category_id,
          name: 'Zero Price Item',
          dineInPricePaise: 0,
          takeawayPricePaise: 0,
          swiggyPricePaise: 0,
          zomatoPricePaise: 0,
          isAvailable: true,
          ownerPin: '1234',
        }),
      ).toThrow('POSITIVE_PRICE_REQUIRED');

      // Photo upload, rapid re-upload (same-ms safety), data URL read, and removal
      const photoSrcDir = path.dirname(legacyPath);
      const srcPng = path.join(photoSrcDir, 'burger.png');
      fs.writeFileSync(srcPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const photosDir = path.join(photoSrcDir, 'menu-photos');
      const firstPhoto = uploadMenuItemPhoto(db, vegBurger.id, srcPng, photosDir, '1234');
      const withPhoto = uploadMenuItemPhoto(db, vegBurger.id, srcPng, photosDir, '1234');
      expect(withPhoto.photo_path).toMatch(/^retro-media:\/\/menu-photos\//);
      expect(withPhoto.photo_path).not.toBe(firstPhoto.photo_path);
      // Cropped base64 data URL upload replaces previous photo and removes unsupported formats
      const croppedUpload = uploadMenuItemPhoto(
        db,
        vegBurger.id,
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        photosDir,
        '1234',
      );
      expect(croppedUpload.photo_path).toMatch(/^retro-media:\/\/menu-photos\/item-\d+-\d+-[a-f0-9]+\.png$/);
      expect(getMenuPhotoDataUrl(withPhoto.photo_path!, photosDir)).toBeNull();
      expect(() =>
        uploadMenuItemPhoto(db, vegBurger.id, 'data:image/svg+xml;base64,PHN2Zz4=', photosDir, '1234'),
      ).toThrow(/UNSUPPORTED_IMAGE_FORMAT/i);
      const dataUrl = getMenuPhotoDataUrl(croppedUpload.photo_path!, photosDir);
      expect(dataUrl).toMatch(/^data:image\/png;base64,/);
      const removed = removeMenuItemPhoto(db, vegBurger.id, photosDir, '1234');
      expect(removed.photo_path).toBeNull();
      expect(getMenuPhotoDataUrl(croppedUpload.photo_path!, photosDir)).toBeNull();

      // Case-insensitive create-path rejects duplicates instead of silently overwriting
      const beforeCount = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id = ?`).get(vegBurger.category_id) as {
          cnt: number;
        }
      ).cnt;
      expect(() =>
        upsertMenuItem(db, {
          categoryId: vegBurger.category_id,
          name: '  classic veg burger  ',
          dineInPricePaise: 11500,
          takeawayPricePaise: 11500,
          swiggyPricePaise: 11500,
          zomatoPricePaise: 11500,
          isAvailable: true,
          ownerPin: '1234',
        }),
      ).toThrow('MENU_ITEM_ALREADY_EXISTS');
      const afterCount = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id = ?`).get(vegBurger.category_id) as {
          cnt: number;
        }
      ).cnt;
      expect(afterCount).toBe(beforeCount);

      expect(() =>
        upsertCategory(db, {
          name: `  ${catalog.categories[0].name.toLowerCase()}  `,
          ownerPin: '1234',
        }),
      ).toThrow('CATEGORY_ALREADY_EXISTS');

      expect(() =>
        upsertMenuItemVariant(db, {
          menuItemId: club.id,
          name: `  ${club.variants[0].name.toLowerCase()}  `,
          dineInPricePaise: 15000,
          ownerPin: '1234',
        }),
      ).toThrow('VARIANT_ALREADY_EXISTS');

      expect(() =>
        upsertAddon(db, {
          name: `  ${catalog.addons[0].name.toLowerCase()}  `,
          pricePaise: 2500,
          isGlobal: true,
          ownerPin: '1234',
        }),
      ).toThrow('ADDON_ALREADY_EXISTS');

      // Raw SQL insert with differing case/whitespace in same category is blocked by schema unique index
      expect(() =>
        db.prepare(
          `INSERT INTO menu_items (category_id, name, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise)
           VALUES (?, 'CLASSIC VEG BURGER', 10000, 10000, 10000, 10000)`,
        ).run(vegBurger.category_id),
      ).toThrow(/UNIQUE constraint failed/i);

      // listRecentOrders LIKE wildcard escaping & status filter
      expect(listRecentOrders(db, { query: '%_\\', status: 'CANCELLED' })).toEqual([]);

      // countRecentOrders with businessDate, status, and query filters
      const ownerRow = db.prepare(`SELECT id FROM staff_users WHERE role = 'OWNER'`).get() as { id: number };
      db.prepare(`INSERT INTO customers (name, phone_e164) VALUES ('Priya', '+919800011122')`).run();
      const custRow = db.prepare(`SELECT id FROM customers WHERE phone_e164 = '+919800011122'`).get() as {
        id: number;
      };
      const insertOrder = db.prepare(
        `INSERT INTO orders (channel, order_mode, table_number, status, gst_liability, business_date, daily_token, invoice_number, fy_code, customer_id, created_by_staff_id)
         VALUES (?, ?, ?, ?, 'RESTAURANT_5PCT', ?, ?, ?, '26-27', ?, ?)`,
      );
      insertOrder.run('DINE_IN', 'TABLE_TAB', 'T1', 'SETTLED', '2026-12-17', 1, 'RC/26-27/0001', custRow.id, ownerRow.id);
      insertOrder.run('TAKEAWAY', 'COUNTER_PAY', null, 'SETTLED', '2026-12-18', 2, 'RC/26-27/0002', null, ownerRow.id);
      insertOrder.run('DINE_IN', 'TABLE_TAB', 'T2', 'CANCELLED', '2026-12-18', 3, null, null, ownerRow.id);

      expect(countRecentOrders(db)).toBe(3);
      expect(countRecentOrders(db, { businessDate: '2026-12-18' })).toBe(2);
      expect(countRecentOrders(db, { status: 'CANCELLED' })).toBe(1);
      expect(countRecentOrders(db, { businessDate: '2026-12-18', status: 'SETTLED' })).toBe(1);
      expect(countRecentOrders(db, { query: 'Priya' })).toBe(1);
      expect(countRecentOrders(db, { query: 'RC/26-27/0002' })).toBe(1);
    } finally {
      db.close();
    }
  });

  it('copies bundled receipt BMP and all 94 seed photos into userData on fresh seed without personal overrides', () => {
    const dbPath = createTempDbPath();
    const userDataDir = path.join(path.dirname(dbPath), 'fresh-user-data');
    const resourcesDir = path.resolve(__dirname, '../../../resources');
    const db = openDatabase(dbPath);

    try {
      seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });

      const settingsRows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{
        key: string;
        value: string;
      }>;
      const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));
      const expectedBmp = path.join(userDataDir, 'retro-receipt-logo.bmp');

      expect(settings.logo_path).toBe(expectedBmp);
      expect(fs.existsSync(expectedBmp)).toBe(true);
      expect(fs.statSync(expectedBmp).size).toBeGreaterThan(0);

      // Keep generic defaults
      expect(settings.address).toBe('Shop 12, Retro Plaza, Main Market Road');
      expect(settings.phone).toBe('+919876543210');
      expect(settings.gstin).toBe('');
      expect(settings.fssai_license).toBe('');
      expect(settings.currency_symbol).toBe('Rs.');

      const catalog = getCatalog(db);
      expect(catalog.items).toHaveLength(94);
      const photosDir = path.join(userDataDir, 'menu-photos');
      for (const item of catalog.items) {
        expect(item.photo_path).toMatch(/^retro-media:\/\/menu-photos\/item-\d+-[A-Z0-9-]+\.png$/);
        const dataUrl = getMenuPhotoDataUrl(item.photo_path!, photosDir);
        expect(dataUrl).toMatch(/^data:image\/png;base64,/);
      }

      // Subsequent restarts preserve intentional user removals of a photo or logo_path
      const removedItem = removeMenuItemPhoto(db, catalog.items[0].id, photosDir, '1234');
      expect(removedItem.photo_path).toBeNull();
      updateRestaurantSettings(db, { logo_path: '' }, '1234');

      seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });

      const afterItem = db
        .prepare(`SELECT photo_path FROM menu_items WHERE id = ?`)
        .get(catalog.items[0].id) as { photo_path: string | null };
      const afterLogo = db
        .prepare(`SELECT value FROM settings WHERE key = 'logo_path'`)
        .get() as { value: string };
      expect(afterItem.photo_path).toBeNull();
      expect(afterLogo.value).toBe('');

      // Verify custom logo bytes at default path are NOT overwritten on restart
      const customBmpPath = path.join(userDataDir, 'retro-receipt-logo.bmp');
      const customContent = Buffer.from('BMcustom-logo-bytes');
      fs.writeFileSync(customBmpPath, customContent);
      db.prepare(`UPDATE settings SET value = ? WHERE key = 'logo_path'`).run(customBmpPath);
      seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });
      expect(fs.readFileSync(customBmpPath)).toEqual(customContent);
    } finally {
      db.close();
    }
  });

  it('re-imports JSON and CSV with differing case/whitespace without UNIQUE constraint errors and normalizes short_code', () => {
    const db = openDatabase(createTempDbPath());

    try {
      importMenuFromJson(db, {
        categories: [{ name: 'Burgers', sortOrder: 1 }],
        addons: [{ name: 'Extra Cheese', pricePaise: 2000, isGlobal: true, sortOrder: 1 }],
        items: [
          {
            category: 'Burgers',
            name: 'Classic Veg Burger',
            shortCode: 'brg-cv',
            dineInPricePaise: 9900,
            variants: [{ name: 'Regular', dineInPricePaise: 9900, sortOrder: 1 }],
            addonNames: ['Extra Cheese'],
          },
        ],
      });

      // Re-import via JSON with differing case and surrounding whitespace
      const jsonStats = importMenuFromJson(db, {
        categories: [{ name: '  burgers  ', sortOrder: 1 }],
        addons: [{ name: '  extra cheese  ', pricePaise: 2500, isGlobal: true, sortOrder: 1 }],
        items: [
          {
            category: '  BURGERS ',
            name: '  classic veg burger  ',
            shortCode: '  brg-cv  ',
            dineInPricePaise: 10900,
            variants: [{ name: '  regular  ', dineInPricePaise: 10900, sortOrder: 1 }],
            addonNames: ['  EXTRA CHEESE  '],
          },
        ],
      });
      expect(jsonStats).toEqual({
        categoriesCount: 1,
        itemsCount: 1,
        variantsCount: 1,
        addonsCount: 1,
      });

      expect((db.prepare(`SELECT COUNT(*) AS c FROM categories`).get() as { c: number }).c).toBe(1);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM menu_items`).get() as { c: number }).c).toBe(1);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM addons`).get() as { c: number }).c).toBe(1);
      expect((db.prepare(`SELECT COUNT(*) AS c FROM menu_item_variants`).get() as { c: number }).c).toBe(1);

      const updatedItem = db
        .prepare(`SELECT name, short_code, dine_in_price_paise FROM menu_items`)
        .get() as { name: string; short_code: string; dine_in_price_paise: number };
      expect(updatedItem).toEqual({
        name: 'classic veg burger',
        short_code: 'BRG-CV',
        dine_in_price_paise: 10900,
      });

      // Re-import via CSV with differing case across variant rows and existing categories/addons
      const csv = [
        'category,name,short_code,dine_in_price_paise,variant_name,addon_names',
        '  burgers  ,  Classic Veg Burger  ,  brg-cv  ,11900,,  extra cheese  ',
        'Sandwiches,Club Sandwich,  snd-cl  ,13900,Veg,  EXTRA CHEESE  ',
        '  sandwiches  ,  club sandwich  ,,13900,Non-Veg,  extra cheese  ',
      ].join('\n');

      const csvStats = importMenuFromCsv(db, csv);
      expect(csvStats.categoriesCount).toBe(2);
      expect(csvStats.itemsCount).toBe(2);
      expect(csvStats.variantsCount).toBe(2);

      const club = db
        .prepare(`SELECT id, short_code, has_variants FROM menu_items WHERE LOWER(name) = 'club sandwich'`)
        .get() as { id: number; short_code: string; has_variants: number };
      expect(club.short_code).toBe('SND-CL');
      expect(club.has_variants).toBe(1);

      const clubVariants = db
        .prepare(`SELECT name FROM menu_item_variants WHERE menu_item_id = ? AND is_active = 1 ORDER BY name`)
        .all(club.id) as Array<{ name: string }>;
      expect(clubVariants.map((v) => v.name)).toEqual(['Non-Veg', 'Veg']);
    } finally {
      db.close();
    }
  });

  it('auto-upgrades a legacy 16-category/98-item DB with existing orders once, preserving orders, stock links, and photos', () => {
    const dbPath = createTempDbPath();
    const userDataDir = path.join(path.dirname(dbPath), 'upgrade-user-data');
    const resourcesDir = path.resolve(__dirname, '../../../resources');
    const db = openDatabase(dbPath);

    try {
      // Simulate pre-2026-12-menu-94 DB (e.g. legacy 16-category/98-item menu without menu_seed_version)
      seedDefaultsIfEmpty(db);
      db.prepare(`DELETE FROM settings WHERE key = 'menu_seed_version'`).run();

      // Inject legacy 16th category & old names/prices to verify upgrade replaces them
      db.prepare(`INSERT INTO categories (name, sort_order, is_active) VALUES ('Classic Fried Chicken', 16, 1)`).run();
      const legacyCat = db
        .prepare(`SELECT id FROM categories WHERE name = 'Classic Fried Chicken'`)
        .get() as { id: number };
      db.prepare(`INSERT INTO categories (name, sort_order, is_active) VALUES ('Waffle Sticks', 17, 1)`).run();
      const sigCat = db.prepare(`SELECT id FROM categories WHERE name = 'Signatures'`).get() as { id: number };

      // Rename Lay's Chicken -> Lay's Chicken (Signature) and set old Coffee price 2000
      db.prepare(`UPDATE menu_items SET name = ? WHERE short_code = 'SIG-LC'`).run(
        "Lay's Chicken (Signature)",
      );
      db.prepare(`UPDATE menu_items SET dine_in_price_paise = 2000 WHERE short_code = 'WRM-CF'`).run();
      // Move Oreo Blast back to Signatures as in 98-item menu
      db.prepare(
        `UPDATE menu_items SET category_id = ?, name = 'Oreo Blast' WHERE short_code = 'SIG-OB'`,
      ).run(sigCat.id);
      // Add legacy Chicken Wings in Classic Fried Chicken
      db.prepare(
        `INSERT INTO menu_items (category_id, name, short_code, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, is_available, is_veg, sort_order)
         VALUES (?, 'Chicken Wings (4 pcs)', 'CFC-CW', 18000, 18000, 18000, 18000, 1, 0, 1)`,
      ).run(legacyCat.id);

      // Attach stock_item_id and custom photo_path to items that stay and items that move/rename
      const invCoffee = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Legacy Coffee Beans', 'pcs', 10, 1000, 2, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };
      const invOreo = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Legacy Oreo Pack', 'pcs', 12, 1500, 2, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };
      db.prepare(
        `UPDATE menu_items SET stock_item_id = ?, photo_path = 'retro-media://menu-photos/custom-coffee.png' WHERE short_code = 'WRM-CF'`,
      ).run(invCoffee.id);
      db.prepare(
        `UPDATE menu_items SET stock_item_id = ?, photo_path = 'retro-media://menu-photos/custom-oreo.png' WHERE short_code = 'SIG-OB'`,
      ).run(invOreo.id);

      // Create a historical order referencing Lay's Chicken (Signature) so replaceExisting keeps it archived
      const owner = db.prepare(`SELECT id FROM staff_users WHERE role = 'OWNER'`).get() as { id: number };
      const legacySigItem = db
        .prepare(`SELECT id FROM menu_items WHERE short_code = 'SIG-LC'`)
        .get() as { id: number };
      const orderRow = db
        .prepare(
          `INSERT INTO orders (channel, order_mode, status, gst_liability, business_date, daily_token, invoice_number, fy_code, total_paise, created_by_staff_id)
           VALUES ('TAKEAWAY', 'COUNTER_PAY', 'SETTLED', 'RESTAURANT_5PCT', '2026-12-17', 1, 'RC/26-27/0001', '26-27', 14900, ?) RETURNING id`,
        )
        .get(owner.id) as { id: number };
      db.prepare(
        `INSERT INTO order_items (order_id, menu_item_id, item_name_snapshot, qty, base_unit_price_paise, unit_price_paise, line_total_paise)
         VALUES (?, ?, ?, 1, 14900, 14900, 14900)`,
      ).run(orderRow.id, legacySigItem.id, "Lay's Chicken (Signature)");

      // Run startup seed: should perform one-time upgrade to 15 categories / 94 active items
      seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });

      const versionRow = db
        .prepare(`SELECT value FROM settings WHERE key = 'menu_seed_version'`)
        .get() as { value: string } | undefined;
      expect(versionRow?.value).toBe(MENU_SEED_VERSION);

      const activeCategories = (
        db.prepare(`SELECT COUNT(*) AS c FROM categories WHERE is_active = 1`).get() as { c: number }
      ).c;
      const availableItems = (
        db
          .prepare(
            `SELECT COUNT(*) AS c
             FROM menu_items m
             JOIN categories c ON c.id = m.category_id
             WHERE m.is_available = 1 AND c.is_active = 1`,
          )
          .get() as { c: number }
      ).c;
      expect(activeCategories).toBe(15);
      expect(availableItems).toBe(94);

      // Historical order & referenced legacy item preserved
      const preservedOrder = db
        .prepare(`SELECT item_name_snapshot FROM order_items WHERE order_id = ?`)
        .get(orderRow.id) as { item_name_snapshot: string } | undefined;
      expect(preservedOrder?.item_name_snapshot).toBe("Lay's Chicken (Signature)");
      const archivedLegacySig = db
        .prepare(`SELECT is_available FROM menu_items WHERE id = ?`)
        .get(legacySigItem.id) as { is_available: number };
      expect(archivedLegacySig.is_available).toBe(0);

      // Upgraded items have new names, prices, preserved stock links/custom photos, and bundled photos
      const upgradedCoffee = db
        .prepare(
          `SELECT dine_in_price_paise, stock_item_id, photo_path
           FROM menu_items WHERE short_code = 'WRM-CF' AND is_available = 1`,
        )
        .get() as { dine_in_price_paise: number; stock_item_id: number | null; photo_path: string | null };
      expect(upgradedCoffee).toEqual({
        dine_in_price_paise: 2500,
        stock_item_id: invCoffee.id,
        photo_path: 'retro-media://menu-photos/custom-coffee.png',
      });

      const upgradedOreo = db
        .prepare(
          `SELECT mi.name, c.name AS category_name, mi.stock_item_id, mi.photo_path
           FROM menu_items mi
           JOIN categories c ON c.id = mi.category_id
           WHERE mi.short_code = 'SIG-OB' AND mi.is_available = 1`,
        )
        .get() as { name: string; category_name: string; stock_item_id: number | null; photo_path: string | null };
      expect(upgradedOreo).toEqual({
        name: 'Oreo Blast Shake',
        category_name: 'Shakes & Cold Coffee',
        stock_item_id: invOreo.id,
        photo_path: 'retro-media://menu-photos/custom-oreo.png',
      });

      const upgradedWings = db
        .prepare(
          `SELECT mi.name, c.name AS category_name, mi.dine_in_price_paise, mi.photo_path
           FROM menu_items mi
           JOIN categories c ON c.id = mi.category_id
           WHERE mi.short_code = 'CFC-CW' AND mi.is_available = 1`,
        )
        .get() as { name: string; category_name: string; dine_in_price_paise: number; photo_path: string | null };
      expect(upgradedWings.name).toBe('Hot Wings (4 pcs)');
      expect(upgradedWings.category_name).toBe('Fried Chicken');
      expect(upgradedWings.dine_in_price_paise).toBe(17900);
      expect(upgradedWings.photo_path).toMatch(/^retro-media:\/\/menu-photos\/item-\d+-CFC-CW\.png$/);

      // Idempotency on second startup: owner edits (e.g. price change) must NOT be overwritten
      db.prepare(`UPDATE menu_items SET dine_in_price_paise = 2800 WHERE short_code = 'WRM-CF' AND is_available = 1`).run();
      seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });
      const afterSecondStart = db
        .prepare(`SELECT dine_in_price_paise FROM menu_items WHERE short_code = 'WRM-CF' AND is_available = 1`)
        .get() as { dine_in_price_paise: number };
      expect(afterSecondStart.dine_in_price_paise).toBe(2800);
    } finally {
      db.close();
    }
  });

  it('C5: rejects re-enabling a zero-price variantless menu item via toggleMenuItemAvailability', () => {
    const db = openDatabase(createTempDbPath());
    try {
      seedDefaultsIfEmpty(db);
      const cat = getCatalog(db).categories[0];
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const inserted = db
        .prepare(
          `INSERT INTO menu_items (category_id, name, has_variants, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, is_available)
           VALUES (?, 'Unpriced Test Item', 0, 0, 0, 0, 0, 0) RETURNING id`,
        )
        .get(cat.id) as { id: number };

      expect(() => toggleMenuItemAvailability(db, inserted.id, true, { staffId: cashier.id })).toThrow(
        'POSITIVE_PRICE_REQUIRED',
      );
      const after = db.prepare(`SELECT is_available FROM menu_items WHERE id = ?`).get(inserted.id) as {
        is_available: number;
      };
      expect(after.is_available).toBe(0);
    } finally {
      db.close();
    }
  });

  it('Bug #7: restricts getMenuPhotoDataUrl data: URLs to allowed base64 image MIME types', () => {
    const photosDir = path.dirname(createTempDbPath());
    expect(getMenuPhotoDataUrl('data:image/png;base64,iVBORw0KGgo=', photosDir)).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
    expect(getMenuPhotoDataUrl('data:image/jpeg;base64,/9j/4AAQ', photosDir)).toBe(
      'data:image/jpeg;base64,/9j/4AAQ',
    );
    expect(getMenuPhotoDataUrl('data:image/svg+xml;base64,PHN2Zz4=', photosDir)).toBeNull();
    expect(getMenuPhotoDataUrl('data:text/html;base64,PHNjcmlwdD4=', photosDir)).toBeNull();
    expect(getMenuPhotoDataUrl('data:image/png,<script>alert(1)</script>', photosDir)).toBeNull();
  });

  it('Bug #13: validates fssai_license, currency_symbol, relay_url, and backup_dir in updateRestaurantSettings', () => {
    const dir = path.dirname(createTempDbPath());
    const db = openDatabase(path.join(dir, 'settings-val.sqlite'));
    try {
      seedDefaultsIfEmpty(db);
      expect(() => updateRestaurantSettings(db, { fssai_license: '12345' }, '1234')).toThrow(
        'INVALID_FSSAI_LICENSE',
      );
      expect(() => updateRestaurantSettings(db, { currency_symbol: '€' }, '1234')).toThrow(
        'INVALID_CURRENCY_SYMBOL',
      );
      expect(() => updateRestaurantSettings(db, { relay_url: 'ftp://bad.example' }, '1234')).toThrow(
        'INVALID_RELAY_URL',
      );
      expect(() => updateRestaurantSettings(db, { relay_url: 'not-a-url' }, '1234')).toThrow(
        'INVALID_RELAY_URL',
      );

      const fileNotDir = path.join(dir, 'not-a-dir.txt');
      fs.writeFileSync(fileNotDir, 'x');
      expect(() => updateRestaurantSettings(db, { backup_dir: fileNotDir }, '1234')).toThrow(
        'INVALID_BACKUP_DIR',
      );

      const backupDir = path.join(dir, 'valid-backups');
      const updated = updateRestaurantSettings(
        db,
        {
          fssai_license: '11524001000123',
          currency_symbol: '₹',
          relay_url: 'http://localhost:8787',
          backup_dir: backupDir,
          gst_enabled: 'false',
          printer_width_mm: '58',
        },
        '1234',
      );
      expect(updated.fssai_license).toBe('11524001000123');
      expect(updated.currency_symbol).toBe('₹');
      expect(updated.relay_url).toBe('http://localhost:8787');
      expect(updated.backup_dir).toBe(backupDir);
      expect(updated.gst_enabled).toBe(false);
      expect(updated.printer_width_mm).toBe(58);
      expect(() => updateRestaurantSettings(db, { gst_enabled: 'maybe' }, '1234')).toThrow(
        'INVALID_GST_ENABLED',
      );
      expect(() => updateRestaurantSettings(db, { printer_width_mm: '72' }, '1234')).toThrow(
        'INVALID_PRINTER_WIDTH',
      );
      const withFooter = updateRestaurantSettings(
        db,
        { receipt_footer: '  Google Review  \r\n\r\n  Wi-Fi: RetroGuest  \n  Line 3 ignored  ' },
        '1234',
      );
      expect(withFooter.receipt_footer).toBe('Google Review\nWi-Fi: RetroGuest');
      expect(() =>
        updateRestaurantSettings(db, { receipt_footer: 'a'.repeat(301) }, '1234'),
      ).toThrow('INVALID_RECEIPT_FOOTER');
    } finally {
      db.close();
    }
  });

  it('Bug #12: enforces unique OPEN table_number via partial SQLite index and safely migrates legacy duplicates', () => {
    const dbPath = createTempDbPath();
    const raw = new Database(dbPath);
    try {
      raw.exec(`
        CREATE TABLE staff_users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL, pin_hash TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '');
        INSERT INTO staff_users (name, role, pin_hash) VALUES ('Cashier', 'CASHIER', 'h');
        CREATE TABLE orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          channel TEXT NOT NULL,
          order_mode TEXT NOT NULL,
          table_number TEXT,
          external_aggregator_id TEXT,
          status TEXT NOT NULL,
          gst_liability TEXT NOT NULL,
          business_date TEXT NOT NULL,
          daily_token INTEGER,
          invoice_number TEXT UNIQUE,
          fy_code TEXT NOT NULL,
          customer_id INTEGER,
          subtotal_paise INTEGER NOT NULL DEFAULT 0,
          packaging_paise INTEGER NOT NULL DEFAULT 0,
          discount_paise INTEGER NOT NULL DEFAULT 0,
          discount_approved_by_staff_id INTEGER,
          taxable_paise INTEGER NOT NULL DEFAULT 0,
          cgst_paise INTEGER NOT NULL DEFAULT 0,
          sgst_paise INTEGER NOT NULL DEFAULT 0,
          round_off_paise INTEGER NOT NULL DEFAULT 0,
          total_paise INTEGER NOT NULL DEFAULT 0,
          created_by_staff_id INTEGER NOT NULL,
          settled_by_staff_id INTEGER,
          created_at TEXT NOT NULL DEFAULT '',
          settled_at TEXT
        );
        INSERT INTO orders (channel, order_mode, table_number, status, gst_liability, business_date, fy_code, created_by_staff_id)
        VALUES ('DINE_IN', 'TABLE_TAB', 'T4', 'OPEN', 'RESTAURANT_5PCT', '2026-12-20', '26-27', 1),
               ('DINE_IN', 'TABLE_TAB', 'T4', 'OPEN', 'RESTAURANT_5PCT', '2026-12-20', '26-27', 1);
      `);
    } finally {
      raw.close();
    }

    const db = openDatabase(dbPath);
    try {
      const rows = db.prepare(`SELECT id, table_number, status FROM orders ORDER BY id ASC`).all() as Array<{
        id: number;
        table_number: string | null;
        status: string;
      }>;
      expect(rows).toHaveLength(2);
      expect(rows[0].table_number).toBeNull();
      expect(rows[0].status).toBe('OPEN');
      expect(rows[1].table_number).toBe('T4');
      expect(rows[1].status).toBe('OPEN');

      // Direct second OPEN insert on T4 must fail with SQLITE_CONSTRAINT_UNIQUE
      expect(() =>
        db
          .prepare(
            `INSERT INTO orders (channel, order_mode, table_number, status, gst_liability, business_date, fy_code, created_by_staff_id)
             VALUES ('DINE_IN', 'TABLE_TAB', 'T4', 'OPEN', 'RESTAURANT_5PCT', '2026-12-20', '26-27', 1)`,
          )
          .run(),
      ).toThrow(/UNIQUE/i);

      // SETTLED order on T4 or another OPEN order with NULL table_number must succeed
      db.prepare(
        `INSERT INTO orders (channel, order_mode, table_number, status, gst_liability, business_date, fy_code, created_by_staff_id)
         VALUES ('DINE_IN', 'TABLE_TAB', 'T4', 'SETTLED', 'RESTAURANT_5PCT', '2026-12-20', '26-27', 1),
                ('TAKEAWAY', 'COUNTER_PAY', NULL, 'OPEN', 'RESTAURANT_5PCT', '2026-12-20', '26-27', 1)`,
      ).run();
    } finally {
      db.close();
    }
  });

  it('seeds Special ₹99 Offer idempotently (26 items at 9900 paise, hidden by default), toggles visibility safely, and calculates GST On/Off totals in integer paise', () => {
    const db = openDatabase(createTempDbPath());
    try {
      seedDefaultsIfEmpty(db);

      expect(SPECIAL_99_OFFER_SEED_ITEMS).toHaveLength(26);
      const initialStatus = getSpecial99OfferStatus(db);
      expect(initialStatus.exists).toBe(true);
      expect(initialStatus.active).toBe(false);
      expect(initialStatus.itemCount).toBe(26);

      // Hidden by default from active POS catalog
      expect(getCatalog(db).categories.some((c) => c.name === SPECIAL_99_OFFER_CATEGORY_NAME)).toBe(false);
      expect(getCatalog(db).items).toHaveLength(94);

      // Verify every seeded offer item is 9900 paise (Dine-In/Takeaway) and 0 for aggregators
      const offerItems = db
        .prepare(
          `SELECT id, name, dine_in_price_paise, takeaway_price_paise, swiggy_price_paise, zomato_price_paise, has_variants, is_veg
           FROM menu_items
           WHERE category_id = ?
           ORDER BY sort_order ASC`,
        )
        .all(initialStatus.categoryId) as Array<{
          id: number;
          name: string;
          dine_in_price_paise: number;
          takeaway_price_paise: number;
          swiggy_price_paise: number;
          zomato_price_paise: number;
          has_variants: number;
          is_veg: number;
        }>;
      expect(offerItems).toHaveLength(26);
      for (const item of offerItems) {
        expect(item.dine_in_price_paise).toBe(SPECIAL_99_OFFER_PRICE_PAISE);
        expect(item.takeaway_price_paise).toBe(SPECIAL_99_OFFER_PRICE_PAISE);
        expect(item.swiggy_price_paise).toBe(0);
        expect(item.zomato_price_paise).toBe(0);
      }

      const chickenNoodles = offerItems.find((i) => i.name === 'Chicken Noodles (₹99)');
      expect(chickenNoodles?.is_veg).toBe(0);

      const clubSandwich = offerItems.find((i) => i.name === 'Club Sandwich (₹99)');
      expect(clubSandwich?.has_variants).toBe(1);
      const clubVariants = db
        .prepare(
          `SELECT name, dine_in_price_paise, takeaway_price_paise, is_active
           FROM menu_item_variants
           WHERE menu_item_id = ?
           ORDER BY sort_order ASC`,
        )
        .all(clubSandwich!.id) as Array<{
          name: string;
          dine_in_price_paise: number;
          takeaway_price_paise: number;
          is_active: number;
        }>;
      expect(clubVariants).toEqual([
        { name: 'Veg', dine_in_price_paise: 9900, takeaway_price_paise: 9900, is_active: 1 },
        { name: 'Non-Veg', dine_in_price_paise: 9900, takeaway_price_paise: 9900, is_active: 1 },
      ]);

      // Re-running ensureSpecial99OfferMenu and seedDefaultsIfEmpty creates zero duplicates
      const rerun = ensureSpecial99OfferMenu(db);
      expect(rerun.insertedItems).toBe(0);
      expect(rerun.skippedItems).toBe(26);
      seedDefaultsIfEmpty(db);
      expect(getSpecial99OfferStatus(db).itemCount).toBe(26);

      // Invalid Owner PIN cannot toggle offer menu
      expect(() => setSpecial99OfferActive(db, true, '9999')).toThrow('INVALID_OWNER_PIN');

      // Activate offer menu: appears in active POS catalog with all 26 items
      const activated = setSpecial99OfferActive(db, true, '1234');
      expect(activated.active).toBe(true);
      const activeCatalog = getCatalog(db);
      expect(activeCatalog.categories.some((c) => c.name === SPECIAL_99_OFFER_CATEGORY_NAME)).toBe(true);
      expect(activeCatalog.items).toHaveLength(120);

      // Re-running seedDefaultsIfEmpty preserves Owner's Active toggle state
      seedDefaultsIfEmpty(db);
      expect(getSpecial99OfferStatus(db).active).toBe(true);

      // Aggregator orders reject Special ₹99 Offer items
      const popcorn = offerItems.find((i) => i.name === 'Chicken Popcorn (₹99)')!;
      expect(() =>
        settleOrder(db, {
          channel: 'SWIGGY',
          orderMode: 'AGGREGATOR',
          externalAggregatorId: '1234',
          staffId: 2,
          items: [{ menuItemId: popcorn.id, qty: 1 }],
        }),
      ).toThrow('OFFER_NOT_AVAILABLE_ON_CHANNEL');

      // Checkout with GST ON (default true): ₹99 inclusive -> taxable 9429, CGST 236, SGST 235, total 9900
      const gstOnSettled = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: 2,
        items: [{ menuItemId: popcorn.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: 9900, cashTenderedPaise: 10000 }],
      });
      expect(gstOnSettled.order.subtotal_paise).toBe(9900);
      expect(gstOnSettled.order.taxable_paise).toBe(9429);
      expect(gstOnSettled.order.cgst_paise).toBe(235);
      expect(gstOnSettled.order.sgst_paise).toBe(236);
      expect(gstOnSettled.order.total_paise).toBe(9900);
      expect(gstOnSettled.order.items[0].item_name_snapshot).toBe('Chicken Popcorn (₹99)');

      // Checkout with GST OFF: 2 x ₹99 -> 19800 total, 0 tax
      updateRestaurantSettings(db, { gst_enabled: 'false' }, '1234');
      const vegVariant = (
        db
          .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Veg'`)
          .get(clubSandwich!.id) as { id: number }
      ).id;
      const gstOffSettled = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: 2,
        items: [{ menuItemId: clubSandwich!.id, variantId: vegVariant, qty: 2 }],
        payments: [{ method: 'UPI', amountPaise: 19800, reference: 'UPI-99' }],
      });
      expect(gstOffSettled.order.subtotal_paise).toBe(19800);
      expect(gstOffSettled.order.cgst_paise).toBe(0);
      expect(gstOffSettled.order.sgst_paise).toBe(0);
      expect(gstOffSettled.order.total_paise).toBe(19800);
      expect(gstOffSettled.order.items[0].item_name_snapshot).toBe('Club Sandwich (₹99) (Veg)');

      // Toggle OFF hides Special ₹99 Offer from active catalog while preserving rows & order history
      const hidden = setSpecial99OfferActive(db, false, '1234');
      expect(hidden.active).toBe(false);
      expect(hidden.itemCount).toBe(26);
      expect(getCatalog(db).categories.some((c) => c.name === SPECIAL_99_OFFER_CATEGORY_NAME)).toBe(false);
      expect(getCatalog(db).items).toHaveLength(94);
      expect(getOrderById(db, gstOnSettled.order.id)?.total_paise).toBe(9900);
      expect(getOrderById(db, gstOffSettled.order.id)?.total_paise).toBe(19800);

      // Re-importing regular menu with replaceExisting=true preserves Special ₹99 Offer & active state
      setSpecial99OfferActive(db, true, '1234');
      importMenuFromJson(db, DEFAULT_RETRO_MENU, { replaceExisting: true });
      const afterImportStatus = getSpecial99OfferStatus(db);
      expect(afterImportStatus.active).toBe(true);
      expect(afterImportStatus.itemCount).toBe(26);
      const popcornAfterImport = db
        .prepare(`SELECT is_available FROM menu_items WHERE id = ?`)
        .get(popcorn.id) as { is_available: number };
      expect(popcornAfterImport.is_available).toBe(1);
    } finally {
      db.close();
    }
  });
});
