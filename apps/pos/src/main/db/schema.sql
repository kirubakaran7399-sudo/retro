CREATE TABLE IF NOT EXISTS staff_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('OWNER', 'CASHIER')),
  pin_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  unit TEXT NOT NULL CHECK (unit IN ('pcs', 'kg', 'g', 'L', 'ml')),
  current_qty REAL NOT NULL DEFAULT 0,
  unit_cost_paise INTEGER NOT NULL DEFAULT 0,
  low_stock_threshold REAL NOT NULL DEFAULT 0,
  tracking_mode TEXT NOT NULL CHECK (tracking_mode IN ('AUTO_SALE', 'MANUAL')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  short_code TEXT,
  has_variants INTEGER NOT NULL DEFAULT 0 CHECK (has_variants IN (0, 1)),
  dine_in_price_paise INTEGER NOT NULL DEFAULT 0,
  takeaway_price_paise INTEGER NOT NULL DEFAULT 0,
  swiggy_price_paise INTEGER NOT NULL DEFAULT 0,
  zomato_price_paise INTEGER NOT NULL DEFAULT 0,
  stock_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  is_veg INTEGER NOT NULL DEFAULT 1 CHECK (is_veg IN (0, 1)),
  photo_path TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (category_id, name)
);

CREATE TABLE IF NOT EXISTS menu_item_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dine_in_price_paise INTEGER NOT NULL DEFAULT 0,
  takeaway_price_paise INTEGER NOT NULL DEFAULT 0,
  swiggy_price_paise INTEGER NOT NULL DEFAULT 0,
  zomato_price_paise INTEGER NOT NULL DEFAULT 0,
  stock_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  UNIQUE (menu_item_id, name)
);

CREATE TABLE IF NOT EXISTS addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  price_paise INTEGER NOT NULL DEFAULT 0,
  stock_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
  is_global INTEGER NOT NULL DEFAULT 0 CHECK (is_global IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS menu_item_addons (
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  addon_id INTEGER NOT NULL REFERENCES addons(id) ON DELETE CASCADE,
  PRIMARY KEY (menu_item_id, addon_id)
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  phone_e164 TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL CHECK (channel IN ('DINE_IN', 'TAKEAWAY', 'SWIGGY', 'ZOMATO')),
  order_mode TEXT NOT NULL CHECK (order_mode IN ('COUNTER_PAY', 'TABLE_TAB', 'AGGREGATOR')),
  table_number TEXT,
  external_aggregator_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'SETTLED', 'VOIDED', 'CANCELLED')),
  gst_liability TEXT NOT NULL CHECK (gst_liability IN ('RESTAURANT_5PCT', 'AGGREGATOR_SEC_9_5')),
  business_date TEXT NOT NULL,
  daily_token INTEGER,
  invoice_number TEXT UNIQUE,
  fy_code TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  subtotal_paise INTEGER NOT NULL DEFAULT 0,
  packaging_paise INTEGER NOT NULL DEFAULT 0,
  discount_paise INTEGER NOT NULL DEFAULT 0,
  discount_approved_by_staff_id INTEGER REFERENCES staff_users(id) ON DELETE RESTRICT,
  taxable_paise INTEGER NOT NULL DEFAULT 0,
  cgst_paise INTEGER NOT NULL DEFAULT 0,
  sgst_paise INTEGER NOT NULL DEFAULT 0,
  round_off_paise INTEGER NOT NULL DEFAULT 0,
  total_paise INTEGER NOT NULL DEFAULT 0,
  created_by_staff_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  settled_by_staff_id INTEGER REFERENCES staff_users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('PURCHASE', 'SALE_DEDUCTION', 'WASTAGE', 'ADJUSTMENT', 'VOID_RESTORE')),
  qty_delta REAL NOT NULL,
  unit_cost_paise INTEGER NOT NULL DEFAULT 0,
  reference_order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  note TEXT,
  staff_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
  variant_id INTEGER REFERENCES menu_item_variants(id) ON DELETE RESTRICT,
  item_name_snapshot TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  base_unit_price_paise INTEGER NOT NULL,
  addons_unit_total_paise INTEGER NOT NULL DEFAULT 0,
  unit_price_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL DEFAULT 0,
  line_total_paise INTEGER NOT NULL,
  kot_printed_qty INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS order_item_addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  addon_id INTEGER NOT NULL REFERENCES addons(id) ON DELETE RESTRICT,
  addon_name_snapshot TEXT NOT NULL,
  price_paise INTEGER NOT NULL,
  qty_per_item INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS credit_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  credit_note_number TEXT NOT NULL UNIQUE,
  fy_code TEXT NOT NULL,
  business_date TEXT NOT NULL,
  original_order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  original_invoice_number TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  taxable_paise INTEGER NOT NULL,
  cgst_paise INTEGER NOT NULL,
  sgst_paise INTEGER NOT NULL,
  reason TEXT NOT NULL,
  restore_stock INTEGER NOT NULL DEFAULT 0 CHECK (restore_stock IN (0, 1)),
  approved_by_staff_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS kots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kot_number_daily INTEGER NOT NULL,
  business_date TEXT NOT NULL,
  kot_type TEXT NOT NULL CHECK (kot_type IN ('ORDER', 'CANCEL')),
  cancel_reason TEXT,
  approved_by_staff_id INTEGER REFERENCES staff_users(id) ON DELETE RESTRICT,
  items_json TEXT NOT NULL,
  printed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('CASH', 'UPI', 'CARD', 'AGGREGATOR_PAYOUT')),
  amount_paise INTEGER NOT NULL,
  cash_tendered_paise INTEGER,
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS whatsapp_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  pdf_path TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  provider_message_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS counters (
  counter_key TEXT PRIMARY KEY,
  last_value INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_orders_business_date_status ON orders(business_date, status);
CREATE INDEX IF NOT EXISTS idx_orders_channel ON orders(channel);
CREATE INDEX IF NOT EXISTS idx_orders_table_status ON orders(table_number, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_open_table_unique
  ON orders(table_number)
  WHERE status = 'OPEN' AND table_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_status_retry ON whatsapp_outbox(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_menu_items_category ON menu_items(category_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_items_category_name_nocase ON menu_items(category_id, LOWER(TRIM(name)));
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_kots_order_id ON kots(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_item_id ON stock_movements(inventory_item_id);
