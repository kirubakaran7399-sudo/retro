import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

function resolveSchemaSqlPath(): string {
  const candidates = [
    path.join(__dirname, 'schema.sql'),
    path.resolve(__dirname, '../../src/main/db/schema.sql'),
    path.resolve(process.cwd(), 'src/main/db/schema.sql'),
    path.resolve(process.cwd(), 'apps/pos/src/main/db/schema.sql'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Unable to locate schema.sql. Checked: ${candidates.join(', ')}`);
}

function getTableColumns(db: Database.Database, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function runIdempotentMigrations(db: Database.Database): void {
  const menuItemCols = getTableColumns(db, 'menu_items');
  if (!menuItemCols.has('is_veg')) {
    db.exec(`ALTER TABLE menu_items ADD COLUMN is_veg INTEGER NOT NULL DEFAULT 1 CHECK (is_veg IN (0, 1));`);
  }
  if (!menuItemCols.has('photo_path')) {
    db.exec(`ALTER TABLE menu_items ADD COLUMN photo_path TEXT;`);
  }

  const orderItemCols = getTableColumns(db, 'order_items');
  if (!orderItemCols.has('discount_paise')) {
    db.exec(`ALTER TABLE order_items ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0;`);
  }

  const ordersTableSql =
    (
      db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'`).get() as
        | { sql?: string }
        | undefined
    )?.sql ?? '';
  const paymentsTableSql =
    (
      db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payments'`).get() as
        | { sql?: string }
        | undefined
    )?.sql ?? '';

  const needsOrdersRebuild = !ordersTableSql.includes("'CANCELLED'");
  const needsPaymentsRebuild = !paymentsTableSql.includes("'CARD'");

  if (!needsOrdersRebuild && !needsPaymentsRebuild) {
    return;
  }

  // SQLite ignores PRAGMA foreign_keys changes inside a transaction; toggle outside.
  db.pragma('foreign_keys = OFF');
  try {
    const rebuildTx = db.transaction(() => {
      if (needsOrdersRebuild) {
        db.exec(`
          CREATE TABLE orders_new (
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
          INSERT INTO orders_new (
            id, channel, order_mode, table_number, external_aggregator_id, status, gst_liability,
            business_date, daily_token, invoice_number, fy_code, customer_id,
            subtotal_paise, packaging_paise, discount_paise, discount_approved_by_staff_id,
            taxable_paise, cgst_paise, sgst_paise, round_off_paise, total_paise,
            created_by_staff_id, settled_by_staff_id, created_at, settled_at
          )
          SELECT
            id, channel, order_mode, table_number, external_aggregator_id, status, gst_liability,
            business_date, daily_token, invoice_number, fy_code, customer_id,
            subtotal_paise, packaging_paise, discount_paise, discount_approved_by_staff_id,
            taxable_paise, cgst_paise, sgst_paise, round_off_paise, total_paise,
            created_by_staff_id, settled_by_staff_id, created_at, settled_at
          FROM orders;
          DROP TABLE orders;
          ALTER TABLE orders_new RENAME TO orders;
          CREATE INDEX IF NOT EXISTS idx_orders_business_date_status ON orders(business_date, status);
          CREATE INDEX IF NOT EXISTS idx_orders_channel ON orders(channel);
          CREATE INDEX IF NOT EXISTS idx_orders_table_status ON orders(table_number, status);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_open_table_unique
            ON orders(table_number)
            WHERE status = 'OPEN' AND table_number IS NOT NULL;
        `);
      }

      if (needsPaymentsRebuild) {
        db.exec(`
          CREATE TABLE payments_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            method TEXT NOT NULL CHECK (method IN ('CASH', 'UPI', 'CARD', 'AGGREGATOR_PAYOUT')),
            amount_paise INTEGER NOT NULL,
            cash_tendered_paise INTEGER,
            reference TEXT,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          );
          INSERT INTO payments_new (id, order_id, method, amount_paise, cash_tendered_paise, reference, created_at)
          SELECT id, order_id, method, amount_paise, cash_tendered_paise, reference, created_at FROM payments;
          DROP TABLE payments;
          ALTER TABLE payments_new RENAME TO payments;
          CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
        `);
      }
    });
    rebuildTx.immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const fkViolations = db.pragma('foreign_key_check') as unknown[];
  if (fkViolations.length > 0) {
    throw new Error(`DATABASE_MIGRATION_FK_ERROR: ${JSON.stringify(fkViolations)}`);
  }
}

/**
 * Opens a SQLite database in WAL mode with foreign keys enabled and busy_timeout = 5000ms,
 * and idempotently applies the 18-table POS schema.
 */
function dedupeOpenTableOrders(db: Database.Database): void {
  const hasOrders = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'`)
    .get();
  if (!hasOrders) return;
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE orders
       SET table_number = NULL
       WHERE status = 'OPEN'
         AND table_number IS NOT NULL
         AND id NOT IN (
           SELECT MAX(id)
           FROM orders
           WHERE status = 'OPEN' AND table_number IS NOT NULL
           GROUP BY table_number
         )`,
    ).run();
  });
  tx.immediate();
}

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  dedupeOpenTableOrders(db);
  const schemaSql = fs.readFileSync(resolveSchemaSqlPath(), 'utf-8');
  db.exec(schemaSql);
  runIdempotentMigrations(db);

  return db;
}
