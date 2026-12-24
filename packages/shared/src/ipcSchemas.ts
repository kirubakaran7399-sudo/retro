import { z } from 'zod';

export const positiveIntSchema = z.number().int().positive();
export const nonNegIntSchema = z.number().int().min(0);
export const pinArgSchema = z.string().max(32);
export const businessDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const yearMonthSchema = z.string().regex(/^\d{4}-\d{2}$/);
export const reportPeriodValueSchema = z.string().regex(/^\d{4}-\d{2}(?:-\d{2})?$/);
export const channelSchema = z.enum(['DINE_IN', 'TAKEAWAY', 'SWIGGY', 'ZOMATO']);
export const orderStatusSchema = z.enum(['OPEN', 'SETTLED', 'VOIDED', 'CANCELLED']);
export const paymentMethodSchema = z.enum(['CASH', 'UPI', 'CARD', 'AGGREGATOR_PAYOUT']);
export const inventoryUnitSchema = z.enum(['pcs', 'kg', 'g', 'L', 'ml']);
export const trackingModeSchema = z.enum(['AUTO_SALE', 'MANUAL']);

export const restaurantSettingKeySchema = z.enum([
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
  'printer_width_mm',
  'gst_enabled',
  'currency_symbol',
  'logo_path',
  'receipt_footer',
  'backup_dir',
  'backup_retention_days',
  'relay_url',
  'relay_secret',
  'whatsapp_template_name',
]);

export const upsertCategorySchema = z.object({
  id: positiveIntSchema.optional(),
  name: z.string().min(1).max(120),
  sortOrder: nonNegIntSchema.optional(),
  ownerPin: pinArgSchema,
});

export const upsertMenuItemSchema = z.object({
  id: positiveIntSchema.optional(),
  categoryId: positiveIntSchema,
  name: z.string().min(1).max(160),
  shortCode: z.string().max(32).nullable().optional(),
  dineInPricePaise: nonNegIntSchema,
  takeawayPricePaise: nonNegIntSchema,
  swiggyPricePaise: nonNegIntSchema,
  zomatoPricePaise: nonNegIntSchema,
  stockItemId: positiveIntSchema.nullable().optional(),
  addonIds: z.array(positiveIntSchema).max(100).optional(),
  isAvailable: z.boolean(),
  isVeg: z.boolean().optional(),
  photoPath: z.string().max(1024).nullable().optional(),
  ownerPin: pinArgSchema,
});

export const upsertVariantSchema = z.object({
  id: positiveIntSchema.optional(),
  menuItemId: positiveIntSchema,
  name: z.string().min(1).max(120),
  dineInPricePaise: nonNegIntSchema,
  takeawayPricePaise: nonNegIntSchema.optional(),
  swiggyPricePaise: nonNegIntSchema.optional(),
  zomatoPricePaise: nonNegIntSchema.optional(),
  stockItemId: positiveIntSchema.nullable().optional(),
  isActive: z.boolean().optional(),
  ownerPin: pinArgSchema,
});

export const upsertAddonSchema = z.object({
  id: positiveIntSchema.optional(),
  name: z.string().min(1).max(120),
  pricePaise: nonNegIntSchema,
  stockItemId: positiveIntSchema.nullable().optional(),
  isGlobal: z.boolean(),
  isActive: z.boolean().optional(),
  ownerPin: pinArgSchema,
});

export const toggleAvailabilityAuthSchema = z.union([
  pinArgSchema,
  z.object({
    staffId: positiveIntSchema.optional(),
    ownerPin: pinArgSchema.optional(),
  }),
]);

export const toggleAvailabilityObjectSchema = z.object({
  menuItemId: positiveIntSchema,
  isAvailable: z.boolean(),
  staffId: positiveIntSchema.optional(),
  ownerPin: pinArgSchema.optional(),
});

export const setSpecial99ActiveSchema = z.object({
  active: z.boolean(),
  ownerPin: pinArgSchema,
});

export const menuImportJsonSchema = z.object({
  payload: z.object({
    categories: z
      .array(
        z.object({
          name: z.string().min(1).max(120),
          sortOrder: z.number().int().optional(),
        }),
      )
      .max(500)
      .optional(),
    addons: z
      .array(
        z.object({
          name: z.string().min(1).max(120),
          pricePaise: nonNegIntSchema,
          isGlobal: z.boolean().optional(),
          sortOrder: z.number().int().optional(),
        }),
      )
      .max(1000)
      .optional(),
    items: z
      .array(
        z.object({
          category: z.string().min(1).max(120),
          name: z.string().min(1).max(160),
          shortCode: z.string().max(32).nullable().optional(),
          dineInPricePaise: nonNegIntSchema,
          takeawayPricePaise: nonNegIntSchema.optional(),
          swiggyPricePaise: nonNegIntSchema.optional(),
          zomatoPricePaise: nonNegIntSchema.optional(),
          sortOrder: z.number().int().optional(),
          isAvailable: z.boolean().optional(),
          isVeg: z.boolean().optional(),
          photoPath: z.string().max(1024).nullable().optional(),
          variants: z
            .array(
              z.object({
                name: z.string().min(1).max(120),
                dineInPricePaise: nonNegIntSchema,
                takeawayPricePaise: nonNegIntSchema.optional(),
                swiggyPricePaise: nonNegIntSchema.optional(),
                zomatoPricePaise: nonNegIntSchema.optional(),
                sortOrder: z.number().int().optional(),
              }),
            )
            .max(100)
            .optional(),
          addonNames: z.array(z.string().max(120)).max(100).optional(),
        }),
      )
      .max(5000),
  }),
  ownerPin: pinArgSchema,
});

export const menuImportCsvSchema = z.object({
  csvText: z.string().max(5_000_000),
  ownerPin: pinArgSchema,
});

const orderItemAddonInputSchema = z.object({
  addonId: positiveIntSchema,
  qtyPerItem: positiveIntSchema.optional(),
});

const orderItemInputSchema = z.object({
  orderItemId: positiveIntSchema.optional(),
  menuItemId: positiveIntSchema,
  variantId: positiveIntSchema.nullable().optional(),
  qty: positiveIntSchema,
  discountPaise: nonNegIntSchema.optional(),
  notes: z.string().max(500).nullable().optional(),
  addons: z.array(orderItemAddonInputSchema).max(50).optional(),
});

export const saveOpenOrderSchema = z.object({
  orderId: positiveIntSchema.optional(),
  channel: z.enum(['DINE_IN', 'TAKEAWAY']),
  orderMode: z.enum(['TABLE_TAB', 'COUNTER_PAY']),
  tableNumber: z.string().max(16).nullable().optional(),
  staffId: positiveIntSchema,
  items: z.array(orderItemInputSchema).min(1).max(500),
  packagingPaise: nonNegIntSchema.optional(),
  discountPaise: nonNegIntSchema.optional(),
  ownerPin: pinArgSchema.optional(),
  skipKot: z.boolean().optional(),
});

const paymentInputSchema = z.object({
  method: paymentMethodSchema,
  amountPaise: nonNegIntSchema,
  cashTenderedPaise: nonNegIntSchema.nullable().optional(),
  reference: z.string().max(120).nullable().optional(),
});

export const settleOrderSchema = z.object({
  orderId: positiveIntSchema.optional(),
  channel: channelSchema.optional(),
  orderMode: z.enum(['COUNTER_PAY', 'TABLE_TAB', 'AGGREGATOR']).optional(),
  tableNumber: z.string().max(16).nullable().optional(),
  externalAggregatorId: z.string().max(32).nullable().optional(),
  staffId: positiveIntSchema,
  items: z.array(orderItemInputSchema).max(500).optional(),
  packagingPaise: nonNegIntSchema.optional(),
  discountPaise: nonNegIntSchema.optional(),
  ownerPin: pinArgSchema.optional(),
  payments: z.array(paymentInputSchema).max(20).optional(),
  customerPhone: z.string().max(32).nullable().optional(),
  customerName: z.string().max(160).nullable().optional(),
});

export const listRecentOrdersOptionsSchema = z
  .object({
    businessDate: businessDateSchema.optional(),
    query: z.string().max(200).optional(),
    status: orderStatusSchema.optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: nonNegIntSchema.optional(),
  })
  .optional();

export const countRecentOrdersOptionsSchema = z
  .object({
    businessDate: businessDateSchema.optional(),
    query: z.string().max(200).optional(),
    status: orderStatusSchema.optional(),
  })
  .optional();

export const settingsPatchSchema = z.partialRecord(
  restaurantSettingKeySchema,
  z.string().max(2000),
);

export const recordStockMovementSchema = z.object({
  inventoryItemId: positiveIntSchema,
  movementType: z.enum(['PURCHASE', 'WASTAGE', 'ADJUSTMENT']),
  qty: z.number(),
  unitCostPaise: nonNegIntSchema.optional(),
  note: z.string().max(500).optional(),
  ownerPin: pinArgSchema,
});

export const upsertInventoryItemSchema = z.object({
  id: positiveIntSchema.optional(),
  name: z.string().min(1).max(120),
  unit: inventoryUnitSchema,
  currentQty: z.number().min(0).optional(),
  unitCostPaise: nonNegIntSchema,
  lowStockThreshold: z.number().min(0),
  trackingMode: trackingModeSchema,
  isActive: z.boolean().optional(),
  ownerPin: pinArgSchema,
});

export const reportPeriodTypeSchema = z.enum(['DAILY', 'MONTHLY']);

export const testPrintInputSchema = z
  .union([
    z.string().max(256),
    z.object({
      printerName: z.string().max(256).optional(),
      currencySymbol: z.string().max(16).optional(),
      logoPath: z.string().max(1024).optional(),
    }),
  ])
  .optional();

export const MAX_PRINT_RETRY_BYTES = 512 * 1024;
export const MAX_PRINT_RETRY_BASE64_CHARS = Math.ceil((MAX_PRINT_RETRY_BYTES * 4) / 3) + 4;

export const retryPrintBase64Schema = z
  .string()
  .min(4)
  .max(MAX_PRINT_RETRY_BASE64_CHARS)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((val) => val.length % 4 === 0, { message: 'Invalid base64 padding' });

export const fileDialogFiltersSchema = z
  .array(
    z.object({
      name: z.string().max(100),
      extensions: z.array(z.string().max(20)).max(20),
    }),
  )
  .max(20)
  .optional();
