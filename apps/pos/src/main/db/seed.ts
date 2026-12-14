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
    name: 'Mineral Water 1L Bottle',
    unit: 'pcs',
    currentQty: 48,
    unitCostPaise: 1200,
    lowStockThreshold: 12,
    trackingMode: 'AUTO_SALE',
    linkedMenuItemNames: ['Mineral Water 1L'],
  },
  {
    name: 'Coca-Cola 250ml Bottle',
    unit: 'pcs',
    currentQty: 36,
    unitCostPaise: 2200,
    lowStockThreshold: 10,
    trackingMode: 'AUTO_SALE',
    linkedMenuItemNames: ['Coca-Cola 250ml'],
  },
  {
    name: 'Sprite 250ml Bottle',
    unit: 'pcs',
    currentQty: 36,
    unitCostPaise: 2200,
    lowStockThreshold: 10,
    trackingMode: 'AUTO_SALE',
    linkedMenuItemNames: ['Sprite 250ml'],
  },
  {
    name: 'Diet Coke 300ml Can',
    unit: 'pcs',
    currentQty: 24,
    unitCostPaise: 2800,
    lowStockThreshold: 6,
    trackingMode: 'AUTO_SALE',
    linkedMenuItemNames: ['Diet Coke Can'],
  },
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
    name: 'Arabica Roasted Coffee Beans',
    unit: 'kg',
    currentQty: 4,
    unitCostPaise: 110000,
    lowStockThreshold: 1,
    trackingMode: 'MANUAL',
  },
];

function item(
  category: string,
  name: string,
  shortCode: string,
  dineInRs: number,
  options?: {
    variants?: Array<{ name: string; dineInRs: number }>;
    addonNames?: string[];
  },
): MenuImportItemPayload {
  const dineInPricePaise = Math.round(dineInRs * 100);
  const takeawayPricePaise = dineInPricePaise + 1000;
  const swiggyPricePaise = Math.round(dineInPricePaise * 1.2);
  const zomatoPricePaise = swiggyPricePaise;

  const variants: MenuImportVariantPayload[] | undefined = options?.variants?.map((v, idx) => {
    const vDine = Math.round(v.dineInRs * 100);
    const vTakeaway = vDine + 1000;
    const vAgg = Math.round(vDine * 1.2);
    return {
      name: v.name,
      dineInPricePaise: vDine,
      takeawayPricePaise: vTakeaway,
      swiggyPricePaise: vAgg,
      zomatoPricePaise: vAgg,
      sortOrder: idx + 1,
    };
  });

  return {
    category,
    name,
    shortCode,
    dineInPricePaise,
    takeawayPricePaise,
    swiggyPricePaise,
    zomatoPricePaise,
    variants,
    addonNames: options?.addonNames,
  };
}

export const DEFAULT_RETRO_MENU: MenuImportPayload = {
  categories: [
    { name: 'Hot Coffee', sortOrder: 1 },
    { name: 'Cold Coffee & Frappes', sortOrder: 2 },
    { name: 'Tea & Infusions', sortOrder: 3 },
    { name: 'Shakes & Coolers', sortOrder: 4 },
    { name: 'Cold Drinks & Water', sortOrder: 5 },
    { name: 'Quick Bites & Fries', sortOrder: 6 },
    { name: 'Sandwiches', sortOrder: 7 },
    { name: 'Burgers', sortOrder: 8 },
    { name: 'Wraps & Rolls', sortOrder: 9 },
    { name: 'Pasta', sortOrder: 10 },
    { name: 'Pizza', sortOrder: 11 },
    { name: 'Maggi & Noodles', sortOrder: 12 },
    { name: 'Momos & Starters', sortOrder: 13 },
    { name: 'Combos & Platters', sortOrder: 14 },
    { name: 'Desserts & Brownies', sortOrder: 15 },
    { name: 'Waffles & Pancakes', sortOrder: 16 },
  ],
  addons: [
    { name: 'Extra Cheese', pricePaise: 2000, isGlobal: true, sortOrder: 1 },
    { name: 'Add Ice Cream Scoop', pricePaise: 3500, isGlobal: false, sortOrder: 2 },
    { name: 'Extra Espresso Shot', pricePaise: 3000, isGlobal: false, sortOrder: 3 },
    { name: 'Whipped Cream', pricePaise: 2500, isGlobal: false, sortOrder: 4 },
    { name: 'Peri Peri Dip', pricePaise: 1500, isGlobal: true, sortOrder: 5 },
    { name: 'Garlic Mayo Dip', pricePaise: 1500, isGlobal: true, sortOrder: 6 },
  ],
  items: [
    // 1. Hot Coffee (7)
    item('Hot Coffee', 'Espresso Single Shot', 'ESP', 80, { addonNames: ['Extra Espresso Shot'] }),
    item('Hot Coffee', 'Americano', 'AMR', 100, { addonNames: ['Extra Espresso Shot'] }),
    item('Hot Coffee', 'Classic Cappuccino', 'CAP', 130, { addonNames: ['Extra Espresso Shot'] }),
    item('Hot Coffee', 'Cafe Latte', 'LAT', 140, { addonNames: ['Extra Espresso Shot'] }),
    item('Hot Coffee', 'Retro Cafe Mocha', 'MOC', 155, { addonNames: ['Extra Espresso Shot', 'Whipped Cream'] }),
    item('Hot Coffee', 'Hazelnut Cappuccino', 'HZC', 160, { addonNames: ['Extra Espresso Shot'] }),
    item('Hot Coffee', 'Hot Chocolate', 'HTC', 150, { addonNames: ['Whipped Cream'] }),

    // 2. Cold Coffee & Frappes (6)
    item('Cold Coffee & Frappes', 'Classic Cold Coffee', 'CCF', 140, {
      variants: [{ name: 'Regular', dineInRs: 140 }, { name: 'Large', dineInRs: 180 }],
      addonNames: ['Add Ice Cream Scoop', 'Extra Espresso Shot', 'Whipped Cream'],
    }),
    item('Cold Coffee & Frappes', 'Iced Americano', 'IAM', 120, { addonNames: ['Extra Espresso Shot'] }),
    item('Cold Coffee & Frappes', 'Iced Caramel Latte', 'ICL', 170, { addonNames: ['Extra Espresso Shot'] }),
    item('Cold Coffee & Frappes', 'Mocha Frappe', 'MFR', 180, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Cold Coffee & Frappes', 'Brownie Cold Coffee', 'BCC', 195, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Cold Coffee & Frappes', 'Hazelnut Frappe', 'HFR', 185, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),

    // 3. Tea & Infusions (5)
    item('Tea & Infusions', 'Masala Chai', 'MCH', 50),
    item('Tea & Infusions', 'Ginger Elaichi Chai', 'GEC', 60),
    item('Tea & Infusions', 'Darjeeling Green Tea', 'GRT', 70),
    item('Tea & Infusions', 'Lemon Ice Tea', 'LIT', 110),
    item('Tea & Infusions', 'Peach Ice Tea', 'PIT', 120),

    // 4. Shakes & Coolers (7)
    item('Shakes & Coolers', 'Belgian Chocolate Shake', 'BCS', 170, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Shakes & Coolers', 'Oreo Crumble Shake', 'OCS', 180, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Shakes & Coolers', 'KitKat Crunch Shake', 'KKS', 185, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Shakes & Coolers', 'Strawberry Thick Shake', 'STS', 165, { addonNames: ['Add Ice Cream Scoop'] }),
    item('Shakes & Coolers', 'Mango Tango Shake', 'MTS', 170, { addonNames: ['Add Ice Cream Scoop'] }),
    item('Shakes & Coolers', 'Virgin Mint Mojito', 'VMM', 125),
    item('Shakes & Coolers', 'Blue Lagoon Cooler', 'BLC', 130),

    // 5. Cold Drinks & Water (5)
    item('Cold Drinks & Water', 'Mineral Water 1L', 'MW1', 20),
    item('Cold Drinks & Water', 'Coca-Cola 250ml', 'COK', 40),
    item('Cold Drinks & Water', 'Sprite 250ml', 'SPR', 40),
    item('Cold Drinks & Water', 'Diet Coke Can', 'DCK', 60),
    item('Cold Drinks & Water', 'Fresh Lime Soda', 'FLS', 85),

    // 6. Quick Bites & Fries (7)
    item('Quick Bites & Fries', 'Classic Salted Fries', 'CSF', 95, { addonNames: ['Extra Cheese', 'Peri Peri Dip', 'Garlic Mayo Dip'] }),
    item('Quick Bites & Fries', 'Peri Peri Masala Fries', 'PPF', 115, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),
    item('Quick Bites & Fries', 'Cheesy Loaded Fries', 'CLF', 150, { addonNames: ['Extra Cheese', 'Peri Peri Dip'] }),
    item('Quick Bites & Fries', 'Garlic Bread Classic', 'GBC', 110, { addonNames: ['Extra Cheese'] }),
    item('Quick Bites & Fries', 'Cheese Garlic Bread', 'CGB', 140, { addonNames: ['Extra Cheese'] }),
    item('Quick Bites & Fries', 'Crispy Onion Rings', 'COR', 120, { addonNames: ['Garlic Mayo Dip'] }),
    item('Quick Bites & Fries', 'Potato Cheese Shots', 'PCS', 135, { addonNames: ['Peri Peri Dip', 'Garlic Mayo Dip'] }),

    // 7. Sandwiches (6)
    item('Sandwiches', 'Bombay Masala Grill', 'BMG', 110, { addonNames: ['Extra Cheese'] }),
    item('Sandwiches', 'Cheese Corn Spinach Sandwich', 'CCS', 135, { addonNames: ['Extra Cheese'] }),
    item('Sandwiches', 'Paneer Tikka Grill Sandwich', 'PTG', 160, { addonNames: ['Extra Cheese'] }),
    item('Sandwiches', 'Club Sandwich', 'CSW', 165, {
      variants: [{ name: 'Veg', dineInRs: 165 }, { name: 'Non-Veg', dineInRs: 195 }],
      addonNames: ['Extra Cheese', 'Peri Peri Dip'],
    }),
    item('Sandwiches', 'Pesto Veg Ciabatta', 'PVC', 175, { addonNames: ['Extra Cheese'] }),
    item('Sandwiches', 'Smoked Chicken Mayo Sandwich', 'SCM', 185, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),

    // 8. Burgers (6)
    item('Burgers', 'Retro Aloo Tikki Burger', 'ATB', 99, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),
    item('Burgers', 'Crispy Veg Supreme Burger', 'CVB', 130, { addonNames: ['Extra Cheese', 'Peri Peri Dip'] }),
    item('Burgers', 'Paneer Makhani Burger', 'PMB', 160, { addonNames: ['Extra Cheese'] }),
    item('Burgers', 'Retro Smash Burger', 'RSB', 175, {
      variants: [{ name: 'Veg Patty', dineInRs: 175 }, { name: 'Chicken Patty', dineInRs: 205 }],
      addonNames: ['Extra Cheese', 'Peri Peri Dip'],
    }),
    item('Burgers', 'Crispy Chicken Zinger Burger', 'CZB', 190, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),
    item('Burgers', 'Double Cheese Melt Burger', 'DCM', 210, { addonNames: ['Extra Cheese'] }),

    // 9. Wraps & Rolls (5)
    item('Wraps & Rolls', 'Crispy Veg Tortilla Wrap', 'VTW', 135, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),
    item('Wraps & Rolls', 'Paneer Bhurji Kathi Roll', 'PBK', 155, { addonNames: ['Extra Cheese'] }),
    item('Wraps & Rolls', 'Falafel Hummus Wrap', 'FHW', 165, { addonNames: ['Garlic Mayo Dip'] }),
    item('Wraps & Rolls', 'Chicken Tikka Roll', 'CTR', 185, { addonNames: ['Extra Cheese', 'Garlic Mayo Dip'] }),
    item('Wraps & Rolls', 'Peri Peri Chicken Wrap', 'PCW', 190, { addonNames: ['Extra Cheese', 'Peri Peri Dip'] }),

    // 10. Pasta (6)
    item('Pasta', 'Penne Arrabbiata', 'PAR', 190, {
      variants: [{ name: 'Veg', dineInRs: 190 }, { name: 'Chicken', dineInRs: 230 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pasta', 'Penne Alfredo White Sauce', 'PAL', 200, {
      variants: [{ name: 'Veg', dineInRs: 200 }, { name: 'Chicken', dineInRs: 240 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pasta', 'Pink Sauce Rose Pasta', 'PRP', 210, { addonNames: ['Extra Cheese'] }),
    item('Pasta', 'Spaghetti Aglio Olio', 'SAO', 215, { addonNames: ['Extra Cheese'] }),
    item('Pasta', 'Baked Mac & Cheese', 'BMC', 235, { addonNames: ['Extra Cheese'] }),
    item('Pasta', 'Pesto Basil Penne', 'PBP', 220, { addonNames: ['Extra Cheese'] }),

    // 11. Pizza (6)
    item('Pizza', 'Margherita Pizza', 'MGP', 180, {
      variants: [{ name: 'Regular 8"', dineInRs: 180 }, { name: 'Medium 11"', dineInRs: 270 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pizza', 'Farmhouse Veggie Pizza', 'FVP', 230, {
      variants: [{ name: 'Regular 8"', dineInRs: 230 }, { name: 'Medium 11"', dineInRs: 330 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pizza', 'Tandoori Paneer Pizza', 'TPP', 250, {
      variants: [{ name: 'Regular 8"', dineInRs: 250 }, { name: 'Medium 11"', dineInRs: 360 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pizza', 'Peri Peri Corn & Jalapeno Pizza', 'PCJ', 235, { addonNames: ['Extra Cheese'] }),
    item('Pizza', 'BBQ Chicken Pizza', 'BCP', 275, {
      variants: [{ name: 'Regular 8"', dineInRs: 275 }, { name: 'Medium 11"', dineInRs: 390 }],
      addonNames: ['Extra Cheese'],
    }),
    item('Pizza', 'Loaded Pepperoni Chicken Pizza', 'LPC', 295, { addonNames: ['Extra Cheese'] }),

    // 12. Maggi & Noodles (5)
    item('Maggi & Noodles', 'Classic Butter Maggi', 'CBM', 70, { addonNames: ['Extra Cheese'] }),
    item('Maggi & Noodles', 'Veg Masala Cheese Maggi', 'MCM', 100, { addonNames: ['Extra Cheese'] }),
    item('Maggi & Noodles', 'Chilli Garlic Hakka Noodles', 'CGN', 155),
    item('Maggi & Noodles', 'Schezwan Veg Noodles', 'SVN', 165),
    item('Maggi & Noodles', 'Chicken Hakka Noodles', 'CHN', 190),

    // 13. Momos & Starters (6)
    item('Momos & Starters', 'Veg Steamed Momos (6 pcs)', 'VSM', 110),
    item('Momos & Starters', 'Veg Kurkure Momos (6 pcs)', 'VKM', 140, { addonNames: ['Garlic Mayo Dip'] }),
    item('Momos & Starters', 'Chicken Steamed Momos (6 pcs)', 'CSM', 135),
    item('Momos & Starters', 'Chilli Paneer Dry', 'CPD', 195),
    item('Momos & Starters', 'Honey Chilli Potato', 'HCP', 160),
    item('Momos & Starters', 'Crispy Chicken Popcorn', 'CCP', 175, { addonNames: ['Peri Peri Dip', 'Garlic Mayo Dip'] }),

    // 14. Combos & Platters (6)
    item('Combos & Platters', 'Burger + Fries + Coke Combo', 'BFC', 219),
    item('Combos & Platters', 'Grill Sandwich + Cold Coffee Combo', 'SCC', 239),
    item('Combos & Platters', 'Pasta + Garlic Bread + Ice Tea', 'PGI', 299),
    item('Combos & Platters', 'Pizza + Fries + Mojito Combo', 'PFM', 349),
    item('Combos & Platters', 'Retro Veg Snack Platter', 'VSP', 320, { addonNames: ['Peri Peri Dip', 'Garlic Mayo Dip'] }),
    item('Combos & Platters', 'Retro Non-Veg Grill Platter', 'NVP', 399, { addonNames: ['Peri Peri Dip', 'Garlic Mayo Dip'] }),

    // 15. Desserts & Brownies (6)
    item('Desserts & Brownies', 'Warm Walnut Brownie', 'WWB', 130, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Desserts & Brownies', 'Hot Chocolate Fudge Brownie', 'HFB', 155, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Desserts & Brownies', 'Sizzling Brownie with Ice Cream', 'SBI', 195, { addonNames: ['Add Ice Cream Scoop'] }),
    item('Desserts & Brownies', 'Blueberry Cheesecake Slice', 'BCSL', 180),
    item('Desserts & Brownies', 'Choco Lava Cake', 'CLC', 120, { addonNames: ['Add Ice Cream Scoop'] }),
    item('Desserts & Brownies', 'Tiramisu Jar', 'TMJ', 190),

    // 16. Waffles & Pancakes (6)
    item('Waffles & Pancakes', 'Belgian Dark Choco Waffle', 'BDW', 165, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Waffles & Pancakes', 'Triple Chocolate Waffle', 'TCW', 185, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Waffles & Pancakes', 'Nutella Almond Waffle', 'NAW', 195, { addonNames: ['Add Ice Cream Scoop'] }),
    item('Waffles & Pancakes', 'Maple Butter Pancakes (3 pcs)', 'MBP', 150, { addonNames: ['Add Ice Cream Scoop', 'Whipped Cream'] }),
    item('Waffles & Pancakes', 'Berry Compote Pancakes', 'BCPK', 175, { addonNames: ['Whipped Cream'] }),
    item('Waffles & Pancakes', 'Lotus Biscoff Waffle', 'LBW', 205, { addonNames: ['Add Ice Cream Scoop'] }),
  ],
};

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

/**
 * Idempotently imports categories, add-ons, menu items, and variants into SQLite inside one transaction.
 */
export function importMenuFromJson(db: Database.Database, payload: MenuImportPayload): ImportStats {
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
        is_available, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(category_id, name) DO UPDATE SET
        short_code = excluded.short_code,
        has_variants = excluded.has_variants,
        dine_in_price_paise = excluded.dine_in_price_paise,
        takeaway_price_paise = excluded.takeaway_price_paise,
        swiggy_price_paise = excluded.swiggy_price_paise,
        zomato_price_paise = excluded.zomato_price_paise,
        is_available = 1,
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
        entry.sortOrder ?? idx + 1,
      ) as { id: number };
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
        addonNames: addonList,
        variants: variantName ? [] : undefined,
      };
      itemsMap.set(key, existing);
    } else if (addonList && addonList.length > 0) {
      const merged = new Set([...(existing.addonNames ?? []), ...addonList]);
      existing.addonNames = Array.from(merged);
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

/**
 * Seeds default settings, Owner ('1234') and Cashier ('0000') accounts,
 * the 16-category/95-item menu, and sample inventory items when empty.
 */
export function seedDefaultsIfEmpty(db: Database.Database): void {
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
}
