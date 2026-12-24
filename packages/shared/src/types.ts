export type StaffRole = 'OWNER' | 'CASHIER';

export type Channel = 'DINE_IN' | 'TAKEAWAY' | 'SWIGGY' | 'ZOMATO';

export type OrderMode = 'COUNTER_PAY' | 'TABLE_TAB' | 'AGGREGATOR';

export type OrderStatus = 'OPEN' | 'SETTLED' | 'VOIDED' | 'CANCELLED';

export type GstLiability = 'RESTAURANT_5PCT' | 'AGGREGATOR_SEC_9_5';

export type PaymentMethod = 'CASH' | 'UPI' | 'CARD' | 'AGGREGATOR_PAYOUT';

export type InventoryUnit = 'pcs' | 'kg' | 'g' | 'L' | 'ml';

export type TrackingMode = 'AUTO_SALE' | 'MANUAL';

export type MovementType =
  | 'PURCHASE'
  | 'SALE_DEDUCTION'
  | 'WASTAGE'
  | 'ADJUSTMENT'
  | 'VOID_RESTORE';

export type KotType = 'ORDER' | 'CANCEL';

export type WhatsappOutboxStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SENT'
  | 'FAILED'
  | 'SKIPPED';

export interface StaffUser {
  id: number;
  name: string;
  role: StaffRole;
  pin_hash?: string;
  is_active: boolean;
  created_at: string;
}

export interface StaffSession {
  staffId: number;
  name: string;
  role: StaffRole;
}

export interface RestaurantSettings {
  restaurant_name: string;
  address: string;
  phone: string;
  gstin: string;
  fssai_license: string;
  sac_code: string;
  place_of_supply: string;
  invoice_prefix: string;
  credit_note_prefix: string;
  aggregator_prefix: string;
  business_day_cutoff_hour: number;
  printer_name: string;
  printer_width_mm: 80 | 58;
  gst_enabled: boolean;
  currency_symbol: string;
  logo_path: string;
  receipt_footer: string;
  backup_dir: string;
  backup_retention_days: number;
  relay_url: string;
  relay_secret: string;
  whatsapp_template_name: string;
}

export const SPECIAL_99_OFFER_CATEGORY_NAME = 'Special ₹99 Offer';
export const SPECIAL_99_OFFER_PRICE_PAISE = 9900;

export interface Special99OfferStatus {
  exists: boolean;
  categoryId: number | null;
  active: boolean;
  itemCount: number;
}

export interface Category {
  id: number;
  name: string;
  sort_order: number;
  is_active: boolean;
}

export interface MenuItem {
  id: number;
  category_id: number;
  name: string;
  short_code: string | null;
  has_variants: boolean;
  dine_in_price_paise: number;
  takeaway_price_paise: number;
  swiggy_price_paise: number;
  zomato_price_paise: number;
  stock_item_id: number | null;
  is_available: boolean;
  is_veg: boolean;
  photo_path: string | null;
  sort_order: number;
  created_at: string;
}

export interface MenuItemVariant {
  id: number;
  menu_item_id: number;
  name: string;
  dine_in_price_paise: number;
  takeaway_price_paise: number;
  swiggy_price_paise: number;
  zomato_price_paise: number;
  stock_item_id: number | null;
  sort_order: number;
  is_active: boolean;
}

export interface Addon {
  id: number;
  name: string;
  price_paise: number;
  stock_item_id: number | null;
  is_global: boolean;
  is_active: boolean;
  sort_order: number;
}

export interface MenuItemAddon {
  menu_item_id: number;
  addon_id: number;
}

export interface InventoryItem {
  id: number;
  name: string;
  unit: InventoryUnit;
  current_qty: number;
  unit_cost_paise: number;
  low_stock_threshold: number;
  tracking_mode: TrackingMode;
  is_active: boolean;
  updated_at: string;
}

export interface StockMovement {
  id: number;
  inventory_item_id: number;
  movement_type: MovementType;
  qty_delta: number;
  unit_cost_paise: number;
  reference_order_id: number | null;
  note: string | null;
  staff_id: number;
  created_at: string;
}

export interface Customer {
  id: number;
  name: string | null;
  phone_e164: string;
  created_at: string;
  updated_at: string;
}

export interface Order {
  id: number;
  channel: Channel;
  order_mode: OrderMode;
  table_number: string | null;
  external_aggregator_id: string | null;
  status: OrderStatus;
  gst_liability: GstLiability;
  business_date: string;
  daily_token: number | null;
  invoice_number: string | null;
  fy_code: string;
  customer_id: number | null;
  subtotal_paise: number;
  packaging_paise: number;
  discount_paise: number;
  discount_approved_by_staff_id: number | null;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  round_off_paise: number;
  total_paise: number;
  created_by_staff_id: number;
  settled_by_staff_id: number | null;
  created_at: string;
  settled_at: string | null;
}

export interface OrderItemAddon {
  id: number;
  order_item_id: number;
  addon_id: number;
  addon_name_snapshot: string;
  price_paise: number;
  qty_per_item: number;
}

export interface OrderItem {
  id: number;
  order_id: number;
  menu_item_id: number;
  variant_id: number | null;
  item_name_snapshot: string;
  qty: number;
  base_unit_price_paise: number;
  addons_unit_total_paise: number;
  unit_price_paise: number;
  discount_paise: number;
  line_total_paise: number;
  kot_printed_qty: number;
  notes: string | null;
  addons?: OrderItemAddon[];
}

export interface CreditNote {
  id: number;
  credit_note_number: string;
  fy_code: string;
  business_date: string;
  original_order_id: number;
  original_invoice_number: string;
  amount_paise: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  reason: string;
  restore_stock: boolean;
  approved_by_staff_id: number;
  created_at: string;
}

export interface Kot {
  id: number;
  order_id: number;
  kot_number_daily: number;
  business_date: string;
  kot_type: KotType;
  cancel_reason: string | null;
  approved_by_staff_id: number | null;
  items_json: string;
  printed_at: string;
}

export interface Payment {
  id: number;
  order_id: number;
  method: PaymentMethod;
  amount_paise: number;
  cash_tendered_paise: number | null;
  reference: string | null;
  created_at: string;
}

export interface WhatsappOutboxItem {
  id: number;
  order_id: number;
  phone_e164: string;
  pdf_path: string | null;
  status: WhatsappOutboxStatus;
  retry_count: number;
  next_retry_at: string | null;
  last_error: string | null;
  provider_message_id: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface CounterRow {
  counter_key: string;
  last_value: number;
}

export interface TaxInput {
  subtotalPaise: number;
  packagingPaise: number;
  discountPaise: number;
  gstLiability: GstLiability;
  gstEnabled?: boolean;
}

export interface TaxBreakdown {
  grossPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
}

export interface OrderWithItems extends Order {
  items: OrderItem[];
  payments?: Payment[];
  customer?: Customer | null;
}

export interface SettledOrderResult {
  order: OrderWithItems;
  kots: Kot[];
  outboxItem: WhatsappOutboxItem | null;
}

export interface MenuImportVariantPayload {
  name: string;
  dineInPricePaise: number;
  takeawayPricePaise?: number;
  swiggyPricePaise?: number;
  zomatoPricePaise?: number;
  sortOrder?: number;
}

export interface MenuImportItemPayload {
  category: string;
  name: string;
  shortCode?: string | null;
  dineInPricePaise: number;
  takeawayPricePaise?: number;
  swiggyPricePaise?: number;
  zomatoPricePaise?: number;
  sortOrder?: number;
  isAvailable?: boolean;
  isVeg?: boolean;
  photoPath?: string | null;
  variants?: MenuImportVariantPayload[];
  addonNames?: string[];
}

export interface MenuImportAddonPayload {
  name: string;
  pricePaise: number;
  isGlobal?: boolean;
  sortOrder?: number;
}

export interface MenuImportPayload {
  categories?: Array<{ name: string; sortOrder?: number }>;
  addons?: MenuImportAddonPayload[];
  items: MenuImportItemPayload[];
}

export interface ImportStats {
  categoriesCount: number;
  itemsCount: number;
  variantsCount: number;
  addonsCount: number;
}
