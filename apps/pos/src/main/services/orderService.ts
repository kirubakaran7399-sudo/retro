import type Database from 'better-sqlite3';
import {
  calculateOrderTotals,
  computeBusinessDate,
  computeFyCode,
  normalizeIndianPhone,
  SPECIAL_99_OFFER_CATEGORY_NAME,
  type Channel,
  type CreditNote,
  type Customer,
  type GstLiability,
  type Kot,
  type Order,
  type OrderItem,
  type OrderItemAddon,
  type OrderMode,
  type OrderWithItems,
  type Payment,
  type PaymentMethod,
  type SettledOrderResult,
  type WhatsappOutboxItem,
} from '@retro/shared';
import { verifyOwnerPin } from './authService';

export interface OrderItemAddonInput {
  addonId: number;
  qtyPerItem?: number;
}

export interface OrderItemInput {
  orderItemId?: number;
  menuItemId: number;
  variantId?: number | null;
  qty: number;
  discountPaise?: number;
  notes?: string | null;
  addons?: OrderItemAddonInput[];
}

export interface SaveOpenOrderInput {
  orderId?: number;
  channel: 'DINE_IN' | 'TAKEAWAY';
  orderMode: 'TABLE_TAB' | 'COUNTER_PAY';
  tableNumber?: string | null;
  staffId: number;
  items: OrderItemInput[];
  packagingPaise?: number;
  discountPaise?: number;
  ownerPin?: string;
  skipKot?: boolean;
  now?: Date;
}

export interface PaymentInput {
  method: PaymentMethod;
  amountPaise: number;
  cashTenderedPaise?: number | null;
  reference?: string | null;
}

export interface SettleOrderInput {
  orderId?: number;
  channel?: Channel;
  orderMode?: OrderMode;
  tableNumber?: string | null;
  externalAggregatorId?: string | null;
  staffId: number;
  items?: OrderItemInput[];
  packagingPaise?: number;
  discountPaise?: number;
  ownerPin?: string;
  payments?: PaymentInput[];
  customerPhone?: string | null;
  customerName?: string | null;
  now?: Date;
}

interface MenuItemRow {
  id: number;
  name: string;
  has_variants: number;
  dine_in_price_paise: number;
  takeaway_price_paise: number;
  swiggy_price_paise: number;
  zomato_price_paise: number;
  stock_item_id: number | null;
  is_available: number;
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
  is_active: number;
}

interface AddonRow {
  id: number;
  name: string;
  price_paise: number;
  stock_item_id: number | null;
  is_active: number;
}

interface ResolvedAddon {
  addonId: number;
  name: string;
  pricePaise: number;
  qtyPerItem: number;
}

interface ResolvedOrderLine {
  orderItemId?: number;
  menuItemId: number;
  variantId: number | null;
  itemNameSnapshot: string;
  qty: number;
  baseUnitPricePaise: number;
  addonsUnitTotalPaise: number;
  unitPricePaise: number;
  discountPaise: number;
  lineTotalPaise: number;
  notes: string | null;
  addons: ResolvedAddon[];
  signature: string;
}

interface CreditNoteRow extends Omit<CreditNote, 'restore_stock'> {
  restore_stock: number;
}

const VALID_TABLE_REGEX = /^T(1[0-2]|[1-9])$/;

function getSettingsMap(db: Database.Database): Record<string, string> {
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as Array<{ key: string; value: string }>;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function getCutoffHour(settings: Record<string, string>): number {
  const parsed = Number(settings.business_day_cutoff_hour ?? '4');
  return Number.isFinite(parsed) ? parsed : 4;
}

function nextCounter(db: Database.Database, counterKey: string): number {
  const row = db
    .prepare(
      `INSERT INTO counters (counter_key, last_value) VALUES (?, 1)
       ON CONFLICT(counter_key) DO UPDATE SET last_value = last_value + 1
       RETURNING last_value`,
    )
    .get(counterKey) as { last_value: number };
  return row.last_value;
}

function formatDocumentNumber(prefix: string, fyCode: string, seq: number): string {
  return `${prefix}/${fyCode}/${String(seq).padStart(4, '0')}`;
}

function assertValidTableNumber(tableNumber: string | null | undefined): string {
  const normalized = tableNumber?.trim() ?? '';
  if (!VALID_TABLE_REGEX.test(normalized)) {
    throw new Error(`INVALID_TABLE_NUMBER: "${tableNumber ?? ''}". Expected T1-T12.`);
  }
  return normalized;
}

function assertActiveStaff(db: Database.Database, staffId: number): void {
  const row = db
    .prepare(`SELECT id FROM staff_users WHERE id = ? AND is_active = 1`)
    .get(staffId) as { id: number } | undefined;
  if (!row) {
    throw new Error('INVALID_STAFF');
  }
}

function pickChannelPrice(
  row: {
    dine_in_price_paise: number;
    takeaway_price_paise: number;
    swiggy_price_paise: number;
    zomato_price_paise: number;
  },
  channel: Channel,
): number {
  const raw =
    channel === 'DINE_IN'
      ? row.dine_in_price_paise
      : channel === 'TAKEAWAY'
        ? row.takeaway_price_paise
        : channel === 'SWIGGY'
          ? row.swiggy_price_paise
          : row.zomato_price_paise;

  return raw > 0 ? raw : row.dine_in_price_paise;
}

function buildAddonsSignature(addons: Array<{ addonId: number; qtyPerItem: number }>): string {
  return addons
    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
    .sort()
    .join(',');
}

function buildLineSignature(
  menuItemId: number,
  variantId: number | null,
  notes: string | null,
  addons: Array<{ addonId: number; qtyPerItem: number }>,
  discountPaise = 0,
  unitPricePaise?: number,
): string {
  const base = `${menuItemId}|${variantId ?? ''}|${notes ?? ''}|${discountPaise}|${buildAddonsSignature(addons)}`;
  return unitPricePaise !== undefined ? `${base}|${unitPricePaise}` : base;
}

function resolveOrderLine(
  db: Database.Database,
  channel: Channel,
  input: OrderItemInput,
  allowUnavailableExisting = false,
): ResolvedOrderLine {
  if (!Number.isInteger(input.qty) || input.qty <= 0) {
    throw new Error('INVALID_ITEM_QTY');
  }

  const menuItem = db
    .prepare(
      `SELECT m.id, m.name, m.has_variants, m.dine_in_price_paise, m.takeaway_price_paise,
              m.swiggy_price_paise, m.zomato_price_paise, m.stock_item_id, m.is_available,
              c.name AS category_name, c.is_active AS category_is_active
       FROM menu_items m
       JOIN categories c ON c.id = m.category_id
       WHERE m.id = ?`,
    )
    .get(input.menuItemId) as (MenuItemRow & { category_name: string; category_is_active: number }) | undefined;

  if (
    !menuItem ||
    (!allowUnavailableExisting && (menuItem.is_available !== 1 || menuItem.category_is_active !== 1))
  ) {
    throw new Error(`MENU_ITEM_UNAVAILABLE: ${input.menuItemId}`);
  }

  if (
    !allowUnavailableExisting &&
    (channel === 'SWIGGY' || channel === 'ZOMATO') &&
    menuItem.category_name.trim().toLowerCase() === SPECIAL_99_OFFER_CATEGORY_NAME.toLowerCase()
  ) {
    throw new Error(`OFFER_NOT_AVAILABLE_ON_CHANNEL: ${menuItem.name}`);
  }

  let baseUnitPricePaise: number;
  let itemNameSnapshot = menuItem.name;
  const variantId = input.variantId ?? null;

  if (variantId !== null) {
    const variant = db
      .prepare(
        `SELECT id, menu_item_id, name, dine_in_price_paise, takeaway_price_paise,
                swiggy_price_paise, zomato_price_paise, stock_item_id, is_active
         FROM menu_item_variants WHERE id = ? AND menu_item_id = ?`,
      )
      .get(variantId, menuItem.id) as VariantRow | undefined;

    if (!variant || (!allowUnavailableExisting && variant.is_active !== 1)) {
      throw new Error(`VARIANT_UNAVAILABLE: ${variantId}`);
    }

    baseUnitPricePaise = pickChannelPrice(variant, channel);
    itemNameSnapshot = `${menuItem.name} (${variant.name})`;
  } else {
    if (!allowUnavailableExisting && menuItem.has_variants === 1) {
      throw new Error(`VARIANT_REQUIRED: ${menuItem.name}`);
    }
    baseUnitPricePaise = pickChannelPrice(menuItem, channel);
  }

  const resolvedAddons: ResolvedAddon[] = [];
  let addonsUnitTotalPaise = 0;

  for (const addonInput of input.addons ?? []) {
    const qtyPerItem = addonInput.qtyPerItem ?? 1;
    if (!Number.isInteger(qtyPerItem) || qtyPerItem <= 0) {
      throw new Error('INVALID_ADDON_QTY');
    }

    const addon = db
      .prepare(`SELECT id, name, price_paise, stock_item_id, is_active FROM addons WHERE id = ?`)
      .get(addonInput.addonId) as AddonRow | undefined;

    if (!addon || (!allowUnavailableExisting && addon.is_active !== 1)) {
      throw new Error(`ADDON_UNAVAILABLE: ${addonInput.addonId}`);
    }

    resolvedAddons.push({
      addonId: addon.id,
      name: addon.name,
      pricePaise: addon.price_paise,
      qtyPerItem,
    });
    addonsUnitTotalPaise += addon.price_paise * qtyPerItem;
  }

  const notes = input.notes?.trim() ? input.notes.trim() : null;
  const unitPricePaise = baseUnitPricePaise + addonsUnitTotalPaise;
  const lineTotalPaise = unitPricePaise * input.qty;
  const discountPaise = input.discountPaise ?? 0;
  if (!Number.isInteger(discountPaise) || discountPaise < 0) {
    throw new Error('INVALID_DISCOUNT');
  }
  if (discountPaise > lineTotalPaise) {
    throw new Error('DISCOUNT_EXCEEDS_TOTAL');
  }
  const signature = buildLineSignature(menuItem.id, variantId, notes, resolvedAddons, discountPaise);

  return {
    orderItemId: input.orderItemId,
    menuItemId: menuItem.id,
    variantId,
    itemNameSnapshot,
    qty: input.qty,
    baseUnitPricePaise,
    addonsUnitTotalPaise,
    unitPricePaise,
    discountPaise,
    lineTotalPaise,
    notes,
    addons: resolvedAddons,
    signature,
  };
}

function hydrateOrderItems(db: Database.Database, orderId: number): OrderItem[] {
  const items = db
    .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC`)
    .all(orderId) as OrderItem[];

  if (items.length === 0) {
    return [];
  }

  const selectAddons = db.prepare(`SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id ASC`);
  return items.map((item) => ({
    ...item,
    addons: selectAddons.all(item.id) as OrderItemAddon[],
  }));
}

function hydrateOrder(db: Database.Database, orderId: number): OrderWithItems {
  const order = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
  if (!order) {
    throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
  }

  const items = hydrateOrderItems(db, orderId);
  const payments = db
    .prepare(`SELECT * FROM payments WHERE order_id = ? ORDER BY id ASC`)
    .all(orderId) as Payment[];
  const customer =
    order.customer_id !== null
      ? ((db.prepare(`SELECT * FROM customers WHERE id = ?`).get(order.customer_id) as Customer | undefined) ?? null)
      : null;

  return {
    ...order,
    items,
    payments,
    customer,
  };
}

function syncOrderItems(
  db: Database.Database,
  orderId: number,
  channel: Channel,
  incomingItems: OrderItemInput[],
): void {
  if (incomingItems.length === 0) {
    throw new Error('ORDER_ITEMS_REQUIRED');
  }

  const existingItems = hydrateOrderItems(db, orderId);
  const existingById = new Map<number, OrderItem>();
  for (const row of existingItems) {
    existingById.set(row.id, row);
  }

  const resolvedLines = incomingItems.map((item) => {
    const existingForLine = item.orderItemId !== undefined ? existingById.get(item.orderItemId) : undefined;
    const allowUnavailableExisting =
      existingForLine !== undefined &&
      existingForLine.menu_item_id === item.menuItemId &&
      (existingForLine.variant_id ?? null) === (item.variantId ?? null) &&
      item.qty <= existingForLine.qty;
    return resolveOrderLine(db, channel, item, allowUnavailableExisting);
  });

  const matchedExistingIds = new Set<number>();

  const insertItemStmt = db.prepare(`
    INSERT INTO order_items (
      order_id, menu_item_id, variant_id, item_name_snapshot, qty,
      base_unit_price_paise, addons_unit_total_paise, unit_price_paise,
      discount_paise, line_total_paise, kot_printed_qty, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    RETURNING id
  `);
  const insertAddonStmt = db.prepare(`
    INSERT INTO order_item_addons (
      order_item_id, addon_id, addon_name_snapshot, price_paise, qty_per_item
    ) VALUES (?, ?, ?, ?, ?)
  `);
  const updateItemQtyStmt = db.prepare(`
    UPDATE order_items
    SET item_name_snapshot = ?, qty = ?, base_unit_price_paise = ?,
        addons_unit_total_paise = ?, unit_price_paise = ?, discount_paise = ?, line_total_paise = ?, notes = ?
    WHERE id = ?
  `);

  for (const line of resolvedLines) {
    let matched: OrderItem | undefined;

    if (line.orderItemId !== undefined) {
      matched = existingById.get(line.orderItemId);
      if (!matched) {
        throw new Error(`ORDER_ITEM_NOT_FOUND: ${line.orderItemId}`);
      }
      if (matchedExistingIds.has(matched.id)) {
        throw new Error(`DUPLICATE_ORDER_ITEM_ID: ${matched.id}`);
      }
      const existingAddonSig = buildAddonsSignature(
        (matched.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
      );
      const incomingAddonSig = buildAddonsSignature(line.addons);
      if (
        matched.menu_item_id !== line.menuItemId ||
        (matched.variant_id ?? null) !== (line.variantId ?? null) ||
        existingAddonSig !== incomingAddonSig
      ) {
        throw new Error(`ORDER_ITEM_MISMATCH: ${matched.id}`);
      }
    } else {
      matched = existingItems.find((existing) => {
        if (matchedExistingIds.has(existing.id)) return false;
        const existingSig = buildLineSignature(
          existing.menu_item_id,
          existing.variant_id,
          existing.notes,
          (existing.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
          existing.discount_paise,
        );
        return existingSig === line.signature;
      });
    }

    if (matched) {
      matchedExistingIds.add(matched.id);
      if (line.qty < matched.kot_printed_qty) {
        throw new Error('CANNOT_REDUCE_KOT_PRINTED_QTY');
      }

      updateItemQtyStmt.run(
        line.itemNameSnapshot,
        line.qty,
        line.baseUnitPricePaise,
        line.addonsUnitTotalPaise,
        line.unitPricePaise,
        line.discountPaise,
        line.lineTotalPaise,
        line.notes,
        matched.id,
      );
    } else {
      const inserted = insertItemStmt.get(
        orderId,
        line.menuItemId,
        line.variantId,
        line.itemNameSnapshot,
        line.qty,
        line.baseUnitPricePaise,
        line.addonsUnitTotalPaise,
        line.unitPricePaise,
        line.discountPaise,
        line.lineTotalPaise,
        line.notes,
      ) as { id: number };

      for (const addon of line.addons) {
        insertAddonStmt.run(inserted.id, addon.addonId, addon.name, addon.pricePaise, addon.qtyPerItem);
      }
    }
  }

  for (const existing of existingItems) {
    if (matchedExistingIds.has(existing.id)) continue;
    if (existing.kot_printed_qty > 0) {
      throw new Error('CANNOT_REDUCE_KOT_PRINTED_QTY');
    }
    db.prepare(`DELETE FROM order_items WHERE id = ?`).run(existing.id);
  }
}

function emitPendingKotForOrder(db: Database.Database, orderId: number, businessDate: string): Kot | null {
  const items = hydrateOrderItems(db, orderId);
  const deltaItems = items.filter((item) => item.qty - item.kot_printed_qty > 0);
  if (deltaItems.length === 0) {
    return null;
  }

  const orderRow = db.prepare(`SELECT daily_token FROM orders WHERE id = ?`).get(orderId) as {
    daily_token: number | null;
  };
  if (orderRow.daily_token === null) {
    const token = nextCounter(db, `TOK_${businessDate}`);
    db.prepare(`UPDATE orders SET daily_token = ? WHERE id = ?`).run(token, orderId);
  }

  const kotNumberDaily = nextCounter(db, `KOT_${businessDate}`);
  const payload = deltaItems.map((item) => ({
    orderItemId: item.id,
    menuItemId: item.menu_item_id,
    variantId: item.variant_id,
    itemNameSnapshot: item.item_name_snapshot,
    qty: item.qty - item.kot_printed_qty,
    notes: item.notes,
    addons: (item.addons ?? []).map((a) => ({
      addonId: a.addon_id,
      name: a.addon_name_snapshot,
      qtyPerItem: a.qty_per_item,
    })),
  }));

  const kotRow = db
    .prepare(
      `INSERT INTO kots (
         order_id, kot_number_daily, business_date, kot_type, cancel_reason, approved_by_staff_id, items_json
       ) VALUES (?, ?, ?, 'ORDER', NULL, NULL, ?)
       RETURNING *`,
    )
    .get(orderId, kotNumberDaily, businessDate, JSON.stringify(payload)) as Kot;

  const markPrintedStmt = db.prepare(`UPDATE order_items SET kot_printed_qty = qty WHERE id = ?`);
  for (const item of deltaItems) {
    markPrintedStmt.run(item.id);
  }

  return kotRow;
}

function getOrderItemSums(db: Database.Database, orderId: number): { subtotal: number; lineDiscounts: number } {
  return db
    .prepare(
      `SELECT COALESCE(SUM(line_total_paise), 0) AS subtotal,
              COALESCE(SUM(discount_paise), 0) AS lineDiscounts
       FROM order_items WHERE order_id = ?`,
    )
    .get(orderId) as { subtotal: number; lineDiscounts: number };
}

function assertValidPackaging(packagingPaise: number): void {
  if (!Number.isInteger(packagingPaise) || packagingPaise < 0) {
    throw new Error('INVALID_PACKAGING');
  }
}

function assertValidDiscountInput(discountPaise: number | undefined): void {
  if (discountPaise !== undefined && (!Number.isInteger(discountPaise) || discountPaise < 0)) {
    throw new Error('INVALID_DISCOUNT');
  }
}

function recalculateAndUpdateOrderTotals(
  db: Database.Database,
  orderId: number,
  gstLiability: GstLiability,
  packagingPaise: number,
  discountPaise: number,
  discountApprovedByStaffId: number | null,
): void {
  const sumRow = getOrderItemSums(db, orderId);
  const gstEnabledRow = db.prepare(`SELECT value FROM settings WHERE key = 'gst_enabled'`).get() as
    | { value: string }
    | undefined;
  const rawGst = (gstEnabledRow?.value ?? 'true').trim().toLowerCase();
  const gstEnabled = rawGst !== 'false' && rawGst !== '0';

  const totals = calculateOrderTotals({
    subtotalPaise: sumRow.subtotal,
    packagingPaise,
    discountPaise,
    gstLiability,
    gstEnabled,
  });

  db.prepare(
    `UPDATE orders
     SET subtotal_paise = ?, packaging_paise = ?, discount_paise = ?,
         discount_approved_by_staff_id = ?, taxable_paise = ?,
         cgst_paise = ?, sgst_paise = ?, round_off_paise = ?, total_paise = ?
     WHERE id = ?`,
  ).run(
    sumRow.subtotal,
    Math.round(packagingPaise),
    Math.round(discountPaise),
    discountApprovedByStaffId,
    totals.taxablePaise,
    totals.cgstPaise,
    totals.sgstPaise,
    totals.roundOffPaise,
    totals.totalPaise,
    orderId,
  );
}

function buildBaseLineSignature(
  menuItemId: number,
  variantId: number | null,
  notes: string | null,
  addons: Array<{ addonId: number; qtyPerItem: number }>,
): string {
  return `${menuItemId}|${variantId ?? ''}|${notes ?? ''}|${buildAddonsSignature(addons)}`;
}

function hasDiscountIncreaseOrShift(
  prevItems: OrderItem[],
  nextItems: OrderItem[],
  prevOrderLevelDiscount: number,
  nextOrderLevelDiscount: number,
): boolean {
  if (nextOrderLevelDiscount > prevOrderLevelDiscount) {
    return true;
  }

  const unusedPrev = new Map<number, OrderItem>(prevItems.map((item) => [item.id, item]));
  for (const next of nextItems) {
    if (next.discount_paise <= 0) continue;

    let prev = unusedPrev.get(next.id);
    if (!prev) {
      const nextSig = buildBaseLineSignature(
        next.menu_item_id,
        next.variant_id,
        next.notes,
        (next.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
      );
      prev = Array.from(unusedPrev.values()).find(
        (candidate) =>
          buildBaseLineSignature(
            candidate.menu_item_id,
            candidate.variant_id,
            candidate.notes,
            (candidate.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
          ) === nextSig,
      );
    }

    if (!prev || next.discount_paise > prev.discount_paise) {
      return true;
    }
    unusedPrev.delete(prev.id);
  }
  return false;
}

function resolveDiscountApproval(
  discountPaise: number,
  preverifiedOwnerId: number | null,
  existingDiscountPaise: number,
  existingApprovedByStaffId: number | null,
  hasUnapprovedShift = false,
): number | null {
  if (discountPaise < 0 || !Number.isInteger(discountPaise)) {
    throw new Error('INVALID_DISCOUNT');
  }
  if (discountPaise === 0) {
    return null;
  }

  if (preverifiedOwnerId !== null) {
    return preverifiedOwnerId;
  }

  if (
    !hasUnapprovedShift &&
    existingApprovedByStaffId !== null &&
    discountPaise <= existingDiscountPaise
  ) {
    return existingApprovedByStaffId;
  }

  throw new Error('OWNER_PIN_REQUIRED_FOR_DISCOUNT');
}

function preverifyDiscountOwnerPin(db: Database.Database, ownerPin: string | undefined): number | null {
  if (!ownerPin) {
    return null;
  }
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  return owner.id;
}

function roundQty(qty: number): number {
  return Math.round(qty * 1e6) / 1e6;
}

function deductAutoSaleInventory(db: Database.Database, orderId: number, staffId: number): void {
  const items = hydrateOrderItems(db, orderId);
  const qtyByInventoryId = new Map<number, number>();

  const selectMenuStock = db.prepare(`SELECT stock_item_id FROM menu_items WHERE id = ?`);
  const selectVariantStock = db.prepare(`SELECT stock_item_id FROM menu_item_variants WHERE id = ?`);
  const selectAddonStock = db.prepare(`SELECT stock_item_id FROM addons WHERE id = ?`);

  const accumulate = (stockItemId: number | null | undefined, qty: number) => {
    if (stockItemId == null || qty <= 0) return;
    qtyByInventoryId.set(stockItemId, (qtyByInventoryId.get(stockItemId) ?? 0) + qty);
  };

  for (const item of items) {
    const menuStock = (selectMenuStock.get(item.menu_item_id) as { stock_item_id: number | null } | undefined)
      ?.stock_item_id;
    const variantStock =
      item.variant_id !== null
        ? (selectVariantStock.get(item.variant_id) as { stock_item_id: number | null } | undefined)?.stock_item_id
        : null;

    accumulate(variantStock ?? menuStock, item.qty);

    for (const addon of item.addons ?? []) {
      const addonStock = (selectAddonStock.get(addon.addon_id) as { stock_item_id: number | null } | undefined)
        ?.stock_item_id;
      accumulate(addonStock, item.qty * addon.qty_per_item);
    }
  }

  const selectInventory = db.prepare(
    `SELECT id, current_qty, unit_cost_paise, tracking_mode, is_active FROM inventory_items WHERE id = ?`,
  );
  const updateInventoryQty = db.prepare(
    `UPDATE inventory_items
     SET current_qty = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  );
  const insertMovement = db.prepare(
    `INSERT INTO stock_movements (
       inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id
     ) VALUES (?, 'SALE_DEDUCTION', ?, ?, ?, ?, ?)`,
  );

  for (const [inventoryItemId, deductQty] of qtyByInventoryId.entries()) {
    const inv = selectInventory.get(inventoryItemId) as
      | { id: number; current_qty: number; unit_cost_paise: number; tracking_mode: string; is_active: number }
      | undefined;

    if (!inv || inv.is_active !== 1 || inv.tracking_mode !== 'AUTO_SALE') {
      continue;
    }

    const roundedDeduct = roundQty(deductQty);
    const nextQty = roundQty(inv.current_qty - roundedDeduct);
    updateInventoryQty.run(nextQty, inventoryItemId);
    insertMovement.run(
      inventoryItemId,
      -roundedDeduct,
      inv.unit_cost_paise,
      orderId,
      `Auto-sale deduction for order #${orderId}`,
      staffId,
    );
  }
}

/**
 * Creates or updates an OPEN DINE_IN TABLE_TAB (T1-T12) or TAKEAWAY hold order
 * and prints an incremental ORDER KOT for any newly added item quantities.
 */
export function saveOpenOrder(db: Database.Database, input: SaveOpenOrderInput): OrderWithItems {
  const preverifiedOwnerId = preverifyDiscountOwnerPin(db, input.ownerPin);
  const tx = db.transaction((): OrderWithItems => {
    assertActiveStaff(db, input.staffId);

    if (input.channel !== 'DINE_IN' && input.channel !== 'TAKEAWAY') {
      throw new Error('INVALID_OPEN_ORDER_CHANNEL');
    }

    const tableNumber =
      input.orderMode === 'TABLE_TAB'
        ? assertValidTableNumber(input.tableNumber)
        : input.tableNumber
          ? assertValidTableNumber(input.tableNumber)
          : null;

    if (input.orderMode === 'TABLE_TAB' && input.channel !== 'DINE_IN') {
      throw new Error('TABLE_TAB_REQUIRES_DINE_IN');
    }

    const settings = getSettingsMap(db);
    const cutoffHour = getCutoffHour(settings);
    const now = input.now ?? new Date();
    const gstLiability: GstLiability = 'RESTAURANT_5PCT';

    let orderId = input.orderId;
    let businessDate: string;
    let existingPackaging = 0;
    let existingDiscount = 0;
    let existingApprovedBy: number | null = null;

    if (orderId !== undefined) {
      const existing = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
      if (!existing) {
        throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
      }
      if (existing.status !== 'OPEN') {
        throw new Error('ORDER_NOT_OPEN');
      }

      if (tableNumber !== null) {
        const conflict = db
          .prepare(`SELECT id FROM orders WHERE table_number = ? AND status = 'OPEN' AND id != ?`)
          .get(tableNumber, orderId) as { id: number } | undefined;
        if (conflict) {
          throw new Error(`TABLE_ALREADY_OCCUPIED: ${tableNumber}`);
        }
      }

      businessDate = existing.business_date;
      existingPackaging = existing.packaging_paise;
      existingDiscount = existing.discount_paise;
      existingApprovedBy = existing.discount_approved_by_staff_id;

      db.prepare(`UPDATE orders SET channel = ?, order_mode = ?, table_number = ? WHERE id = ?`).run(
        input.channel,
        input.orderMode,
        tableNumber,
        orderId,
      );
    } else {
      if (tableNumber !== null) {
        const occupied = db
          .prepare(`SELECT id FROM orders WHERE table_number = ? AND status = 'OPEN'`)
          .get(tableNumber) as { id: number } | undefined;
        if (occupied) {
          throw new Error(`TABLE_ALREADY_OCCUPIED: ${tableNumber}`);
        }
      }

      businessDate = computeBusinessDate(now, cutoffHour);
      const fyCode = computeFyCode(businessDate);
      const created = db
        .prepare(
          `INSERT INTO orders (
             channel, order_mode, table_number, status, gst_liability,
             business_date, fy_code, created_by_staff_id
           ) VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?)
           RETURNING id`,
        )
        .get(input.channel, input.orderMode, tableNumber, gstLiability, businessDate, fyCode, input.staffId) as {
        id: number;
      };
      orderId = created.id;
    }

    const packagingPaise = input.packagingPaise ?? existingPackaging;
    assertValidPackaging(packagingPaise);
    assertValidDiscountInput(input.discountPaise);

    const prevItems = input.orderId !== undefined ? hydrateOrderItems(db, orderId) : [];
    const prevLineDiscounts = prevItems.reduce((sum, item) => sum + item.discount_paise, 0);
    const existingOrderLevelDiscount = Math.max(0, existingDiscount - prevLineDiscounts);
    const orderLevelDiscount = input.discountPaise ?? existingOrderLevelDiscount;

    syncOrderItems(db, orderId, input.channel, input.items);

    const sums = getOrderItemSums(db, orderId);
    const totalDiscountPaise = Math.min(sums.lineDiscounts + orderLevelDiscount, sums.subtotal + packagingPaise);
    const nextItems = hydrateOrderItems(db, orderId);
    const shifted =
      preverifiedOwnerId === null &&
      hasDiscountIncreaseOrShift(prevItems, nextItems, existingOrderLevelDiscount, orderLevelDiscount);
    const discountApprovedBy = resolveDiscountApproval(
      totalDiscountPaise,
      preverifiedOwnerId,
      existingDiscount,
      existingApprovedBy,
      shifted,
    );

    const isTableTab = input.orderMode === 'TABLE_TAB';
    if (!(!isTableTab && input.skipKot)) {
      emitPendingKotForOrder(db, orderId, businessDate);
    }
    recalculateAndUpdateOrderTotals(
      db,
      orderId,
      gstLiability,
      packagingPaise,
      totalDiscountPaise,
      discountApprovedBy,
    );

    return hydrateOrder(db, orderId);
  });

  return tx.immediate();
}

/**
 * Moves an OPEN table tab to a free table (T1-T12) or merges it into an occupied table's OPEN order,
 * preserving kot_printed_qty and reassigning KOT records.
 */
export function moveOrMergeTable(
  db: Database.Database,
  fromOrderId: number,
  targetTableNumber: string,
  staffId: number,
): OrderWithItems {
  const tx = db.transaction((): OrderWithItems => {
    assertActiveStaff(db, staffId);
    const targetTable = assertValidTableNumber(targetTableNumber);

    const sourceOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(fromOrderId) as Order | undefined;
    if (!sourceOrder) {
      throw new Error(`ORDER_NOT_FOUND: ${fromOrderId}`);
    }
    if (sourceOrder.status !== 'OPEN') {
      throw new Error('ORDER_NOT_OPEN');
    }
    if (sourceOrder.channel !== 'DINE_IN') {
      throw new Error('MOVE_TABLE_REQUIRES_DINE_IN');
    }

    if (sourceOrder.table_number === targetTable) {
      return hydrateOrder(db, fromOrderId);
    }

    const targetOrder = db
      .prepare(`SELECT * FROM orders WHERE table_number = ? AND status = 'OPEN'`)
      .get(targetTable) as Order | undefined;

    if (targetOrder && targetOrder.channel !== 'DINE_IN') {
      throw new Error('MOVE_TABLE_REQUIRES_DINE_IN');
    }

    if (!targetOrder) {
      db.prepare(`UPDATE orders SET table_number = ?, order_mode = 'TABLE_TAB' WHERE id = ?`).run(
        targetTable,
        fromOrderId,
      );
      return hydrateOrder(db, fromOrderId);
    }

    const sourceItems = hydrateOrderItems(db, fromOrderId);
    const targetItems = hydrateOrderItems(db, targetOrder.id);

    const updateTargetLine = db.prepare(
      `UPDATE order_items SET qty = ?, kot_printed_qty = ?, discount_paise = ?, line_total_paise = ? WHERE id = ?`,
    );
    const reassignLine = db.prepare(`UPDATE order_items SET order_id = ? WHERE id = ?`);
    const deleteSourceLine = db.prepare(`DELETE FROM order_items WHERE id = ?`);

    for (const srcItem of sourceItems) {
      const srcSig = buildLineSignature(
        srcItem.menu_item_id,
        srcItem.variant_id,
        srcItem.notes,
        (srcItem.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
        srcItem.discount_paise,
        srcItem.unit_price_paise,
      );

      const matchingTarget = targetItems.find((tItem) => {
        const tSig = buildLineSignature(
          tItem.menu_item_id,
          tItem.variant_id,
          tItem.notes,
          (tItem.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
          tItem.discount_paise,
          tItem.unit_price_paise,
        );
        return tSig === srcSig;
      });

      if (matchingTarget) {
        const newQty = matchingTarget.qty + srcItem.qty;
        const newPrintedQty = matchingTarget.kot_printed_qty + srcItem.kot_printed_qty;
        const newDiscount = matchingTarget.discount_paise + srcItem.discount_paise;
        const newLineTotal = matchingTarget.unit_price_paise * newQty;
        updateTargetLine.run(newQty, newPrintedQty, newDiscount, newLineTotal, matchingTarget.id);
        matchingTarget.qty = newQty;
        matchingTarget.kot_printed_qty = newPrintedQty;
        matchingTarget.discount_paise = newDiscount;
        matchingTarget.line_total_paise = newLineTotal;
        deleteSourceLine.run(srcItem.id);
      } else {
        reassignLine.run(targetOrder.id, srcItem.id);
      }
    }

    db.prepare(`UPDATE kots SET order_id = ? WHERE order_id = ?`).run(targetOrder.id, fromOrderId);

    if (targetOrder.daily_token === null && sourceOrder.daily_token !== null) {
      db.prepare(`UPDATE orders SET daily_token = ? WHERE id = ?`).run(sourceOrder.daily_token, targetOrder.id);
    }

    const mergedPackaging = targetOrder.packaging_paise + sourceOrder.packaging_paise;
    const mergedDiscount = targetOrder.discount_paise + sourceOrder.discount_paise;
    const mergedDiscountApprovedBy =
      targetOrder.discount_approved_by_staff_id ?? sourceOrder.discount_approved_by_staff_id;

    db.prepare(`DELETE FROM orders WHERE id = ?`).run(fromOrderId);

    recalculateAndUpdateOrderTotals(
      db,
      targetOrder.id,
      targetOrder.gst_liability,
      mergedPackaging,
      mergedDiscount,
      mergedDiscountApprovedBy,
    );

    return hydrateOrder(db, targetOrder.id);
  });

  return tx.immediate();
}

/**
 * Cancels part or all of a KOT-printed order item with Owner PIN & reason,
 * emitting a CANCEL KOT and updating kot_printed_qty + order totals.
 */
export function cancelKotItem(
  db: Database.Database,
  orderId: number,
  orderItemId: number,
  newQty: number,
  reason: string,
  ownerPin: string,
): { order: OrderWithItems; cancelKot: Kot } {
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  const tx = db.transaction((): { order: OrderWithItems; cancelKot: Kot } => {

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new Error('CANCEL_REASON_REQUIRED');
    }

    const order = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
    if (!order) {
      throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    }
    if (order.status !== 'OPEN') {
      throw new Error('ORDER_NOT_OPEN');
    }

    const orderItem = db
      .prepare(`SELECT * FROM order_items WHERE id = ? AND order_id = ?`)
      .get(orderItemId, orderId) as OrderItem | undefined;
    if (!orderItem) {
      throw new Error(`ORDER_ITEM_NOT_FOUND: ${orderItemId}`);
    }

    if (!Number.isInteger(newQty) || newQty < 0 || newQty >= orderItem.kot_printed_qty) {
      throw new Error('INVALID_CANCEL_QTY');
    }

    const cancelledQty = orderItem.kot_printed_qty - newQty;
    const addons = db
      .prepare(`SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id ASC`)
      .all(orderItem.id) as OrderItemAddon[];

    const kotNumberDaily = nextCounter(db, `KOT_${order.business_date}`);
    const cancelPayload = [
      {
        orderItemId: orderItem.id,
        menuItemId: orderItem.menu_item_id,
        variantId: orderItem.variant_id,
        itemNameSnapshot: orderItem.item_name_snapshot,
        cancelledQty,
        newQty,
        notes: orderItem.notes,
        addons: addons.map((a) => ({
          addonId: a.addon_id,
          name: a.addon_name_snapshot,
          qtyPerItem: a.qty_per_item,
        })),
      },
    ];

    const cancelKot = db
      .prepare(
        `INSERT INTO kots (
           order_id, kot_number_daily, business_date, kot_type, cancel_reason, approved_by_staff_id, items_json
         ) VALUES (?, ?, ?, 'CANCEL', ?, ?, ?)
         RETURNING *`,
      )
      .get(orderId, kotNumberDaily, order.business_date, trimmedReason, owner.id, JSON.stringify(cancelPayload)) as Kot;

    let nextOrderPackaging = order.packaging_paise;
    let nextOrderDiscount = order.discount_paise;
    let nextDiscountApprovedBy = order.discount_approved_by_staff_id;

    const unprintedQty = Math.max(0, orderItem.qty - orderItem.kot_printed_qty);
    const finalQty = newQty + unprintedQty;

    if (finalQty === 0) {
      db.prepare(`DELETE FROM order_items WHERE id = ?`).run(orderItem.id);
      const remainingCount = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM order_items WHERE order_id = ?`).get(orderId) as {
          cnt: number;
        }
      ).cnt;

      if (remainingCount === 0) {
        nextOrderPackaging = 0;
        nextOrderDiscount = 0;
        nextDiscountApprovedBy = null;
        db.prepare(
          `UPDATE orders
           SET status = 'CANCELLED', table_number = NULL, settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`,
        ).run(orderId);
      } else {
        const sums = getOrderItemSums(db, orderId);
        nextOrderDiscount = Math.min(
          Math.max(0, order.discount_paise - orderItem.discount_paise),
          sums.subtotal + nextOrderPackaging,
        );
        if (nextOrderDiscount === 0) {
          nextDiscountApprovedBy = null;
        }
      }
    } else {
      const newLineTotal = orderItem.unit_price_paise * finalQty;
      const nextItemDiscount = Math.min(orderItem.discount_paise, newLineTotal);
      db.prepare(
        `UPDATE order_items SET qty = ?, kot_printed_qty = ?, discount_paise = ?, line_total_paise = ? WHERE id = ?`,
      ).run(finalQty, newQty, nextItemDiscount, newLineTotal, orderItem.id);

      const sums = getOrderItemSums(db, orderId);
      nextOrderDiscount = Math.min(
        Math.max(0, order.discount_paise - (orderItem.discount_paise - nextItemDiscount)),
        sums.subtotal + nextOrderPackaging,
      );
      if (nextOrderDiscount === 0) {
        nextDiscountApprovedBy = null;
      }
    }

    recalculateAndUpdateOrderTotals(
      db,
      orderId,
      order.gst_liability,
      nextOrderPackaging,
      nextOrderDiscount,
      nextDiscountApprovedBy,
    );

    return {
      order: hydrateOrder(db, orderId),
      cancelKot,
    };
  });

  return tx.immediate();
}

/**
 * Atomically settles an existing OPEN order or creates & settles a COUNTER_PAY / AGGREGATOR order.
 * Enforces idempotency against duplicate settlement, assigns fiscal invoice numbers,
 * deducts AUTO_SALE stock, and enqueues WhatsApp receipts for valid direct-order phone numbers.
 */
export function settleOrder(db: Database.Database, input: SettleOrderInput): SettledOrderResult {
  const preverifiedOwnerId = preverifyDiscountOwnerPin(db, input.ownerPin);
  const tx = db.transaction((): SettledOrderResult => {
    assertActiveStaff(db, input.staffId);
    const settings = getSettingsMap(db);
    const cutoffHour = getCutoffHour(settings);
    const now = input.now ?? new Date();

    let orderId = input.orderId;
    let channel: Channel;
    let orderMode: OrderMode;
    let gstLiability: GstLiability;
    let businessDate: string;
    let fyCode: string;
    let externalAggregatorId: string | null = null;
    let existingPackaging = 0;
    let existingDiscount = 0;
    let existingApprovedBy: number | null = null;

    if (orderId !== undefined) {
      const existing = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
      if (!existing) {
        throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
      }
      if (existing.status !== 'OPEN') {
        if (existing.status === 'VOIDED') throw new Error('ORDER_VOIDED');
        if (existing.status === 'CANCELLED') throw new Error('ORDER_CANCELLED');
        throw new Error('ORDER_ALREADY_SETTLED');
      }

      if (input.channel !== undefined && input.channel !== existing.channel) {
        throw new Error('CROSS_CHANNEL_SETTLEMENT_NOT_ALLOWED');
      }

      channel = existing.channel;
      const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
      if (
        isAggregator &&
        ((input.tableNumber != null && input.tableNumber.trim() !== '') || existing.table_number !== null)
      ) {
        throw new Error('AGGREGATOR_CANNOT_HAVE_TABLE');
      }
      if (channel === 'TAKEAWAY' && input.orderMode === 'TABLE_TAB') {
        throw new Error('TABLE_TAB_REQUIRES_DINE_IN');
      }

      orderMode = isAggregator ? 'AGGREGATOR' : (input.orderMode ?? existing.order_mode);
      gstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';
      businessDate = computeBusinessDate(now, cutoffHour);
      fyCode = computeFyCode(businessDate);
      externalAggregatorId = input.externalAggregatorId?.trim() || existing.external_aggregator_id;
      existingPackaging = existing.packaging_paise;
      existingDiscount = existing.discount_paise;
      existingApprovedBy = existing.discount_approved_by_staff_id;
    } else {
      if (!input.channel) {
        throw new Error('CHANNEL_REQUIRED');
      }
      if (!input.items || input.items.length === 0) {
        throw new Error('ORDER_ITEMS_REQUIRED');
      }

      channel = input.channel;
      const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
      if (isAggregator && input.tableNumber != null && input.tableNumber.trim() !== '') {
        throw new Error('AGGREGATOR_CANNOT_HAVE_TABLE');
      }
      if (channel === 'TAKEAWAY' && input.orderMode === 'TABLE_TAB') {
        throw new Error('TABLE_TAB_REQUIRES_DINE_IN');
      }

      orderMode = isAggregator
        ? 'AGGREGATOR'
        : (input.orderMode ?? (input.tableNumber ? 'TABLE_TAB' : 'COUNTER_PAY'));
      gstLiability = isAggregator ? 'AGGREGATOR_SEC_9_5' : 'RESTAURANT_5PCT';
      businessDate = computeBusinessDate(now, cutoffHour);
      fyCode = computeFyCode(businessDate);
      externalAggregatorId = isAggregator ? (input.externalAggregatorId?.trim() ?? null) : null;

      const tableNumber = !isAggregator && input.tableNumber ? assertValidTableNumber(input.tableNumber) : null;
      if (tableNumber !== null) {
        const occupied = db
          .prepare(`SELECT id FROM orders WHERE table_number = ? AND status = 'OPEN'`)
          .get(tableNumber) as { id: number } | undefined;
        if (occupied) {
          throw new Error(`TABLE_ALREADY_OCCUPIED: ${tableNumber}`);
        }
      }

      const created = db
        .prepare(
          `INSERT INTO orders (
             channel, order_mode, table_number, external_aggregator_id, status, gst_liability,
             business_date, fy_code, created_by_staff_id
           ) VALUES (?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)
           RETURNING id`,
        )
        .get(
          channel,
          orderMode,
          tableNumber,
          externalAggregatorId,
          gstLiability,
          businessDate,
          fyCode,
          input.staffId,
        ) as { id: number };
      orderId = created.id;
    }

    const isAggregator = channel === 'SWIGGY' || channel === 'ZOMATO';
    if (isAggregator && (!externalAggregatorId || !/^\d{4}$/.test(externalAggregatorId))) {
      throw new Error('INVALID_AGGREGATOR_ID');
    }

    const trimmedPhone = input.customerPhone?.trim();
    const normalizedPhone = !isAggregator && trimmedPhone ? normalizeIndianPhone(trimmedPhone) : null;
    if (!isAggregator && trimmedPhone && !normalizedPhone) {
      throw new Error('INVALID_CUSTOMER_PHONE');
    }

    const packagingPaise = input.packagingPaise ?? existingPackaging;
    assertValidPackaging(packagingPaise);
    assertValidDiscountInput(input.discountPaise);

    const prevItems = input.orderId !== undefined ? hydrateOrderItems(db, orderId) : [];
    const prevLineDiscounts = prevItems.reduce((sum, item) => sum + item.discount_paise, 0);
    const existingOrderLevelDiscount = Math.max(0, existingDiscount - prevLineDiscounts);
    const orderLevelDiscount = input.discountPaise ?? existingOrderLevelDiscount;

    if (input.items !== undefined) {
      syncOrderItems(db, orderId, channel, input.items);
    } else {
      const itemCount = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM order_items WHERE order_id = ?`).get(orderId) as { cnt: number }
      ).cnt;
      if (itemCount === 0) {
        throw new Error('ORDER_ITEMS_REQUIRED');
      }
    }

    const sums = getOrderItemSums(db, orderId);
    const totalDiscountPaise = Math.min(sums.lineDiscounts + orderLevelDiscount, sums.subtotal + packagingPaise);
    const nextItems = hydrateOrderItems(db, orderId);
    const shifted =
      preverifiedOwnerId === null &&
      hasDiscountIncreaseOrShift(prevItems, nextItems, existingOrderLevelDiscount, orderLevelDiscount);
    const discountApprovedBy = resolveDiscountApproval(
      totalDiscountPaise,
      preverifiedOwnerId,
      existingDiscount,
      existingApprovedBy,
      shifted,
    );

    emitPendingKotForOrder(db, orderId, businessDate);
    recalculateAndUpdateOrderTotals(
      db,
      orderId,
      gstLiability,
      packagingPaise,
      totalDiscountPaise,
      discountApprovedBy,
    );

    const totalsRow = db.prepare(`SELECT total_paise FROM orders WHERE id = ?`).get(orderId) as {
      total_paise: number;
    };

    const insertPayment = db.prepare(
      `INSERT INTO payments (order_id, method, amount_paise, cash_tendered_paise, reference)
       VALUES (?, ?, ?, ?, ?)`,
    );

    if (isAggregator) {
      if (input.payments && input.payments.some((p) => p.method !== 'AGGREGATOR_PAYOUT')) {
        throw new Error('AGGREGATOR_ONLY_ALLOWS_AGGREGATOR_PAYOUT');
      }
      insertPayment.run(orderId, 'AGGREGATOR_PAYOUT', totalsRow.total_paise, null, externalAggregatorId);
    } else {
      const payments = input.payments ?? [];
      if (totalsRow.total_paise > 0 && payments.length === 0) {
        throw new Error('PAYMENT_REQUIRED');
      }

      let paymentSum = 0;
      for (const payment of payments) {
        if (payment.method !== 'CASH' && payment.method !== 'UPI' && payment.method !== 'CARD') {
          throw new Error(`INVALID_DIRECT_PAYMENT_METHOD: ${payment.method}`);
        }
        if (!Number.isInteger(payment.amountPaise) || payment.amountPaise < 0) {
          throw new Error('INVALID_PAYMENT_AMOUNT');
        }
        if (
          payment.method === 'CASH' &&
          payment.cashTenderedPaise != null &&
          payment.cashTenderedPaise < payment.amountPaise
        ) {
          throw new Error('INSUFFICIENT_CASH_TENDERED');
        }
        paymentSum += payment.amountPaise;
      }

      if (paymentSum !== totalsRow.total_paise) {
        throw new Error(`PAYMENT_AMOUNT_MISMATCH: expected ${totalsRow.total_paise}, got ${paymentSum}`);
      }

      for (const payment of payments) {
        if (payment.amountPaise === 0 && totalsRow.total_paise > 0) continue;
        insertPayment.run(
          orderId,
          payment.method,
          payment.amountPaise,
          payment.cashTenderedPaise ?? null,
          payment.reference ?? null,
        );
      }
    }

    const invoicePrefix = isAggregator
      ? settings.aggregator_prefix || 'AGG'
      : settings.invoice_prefix || 'RC';
    const counterKey = isAggregator ? `AGG_${fyCode}` : `INV_${fyCode}`;
    const invoiceSeq = nextCounter(db, counterKey);
    const invoiceNumber = formatDocumentNumber(invoicePrefix, fyCode, invoiceSeq);

    let customerId: number | null = null;
    let outboxItem: WhatsappOutboxItem | null = null;

    if (!isAggregator && normalizedPhone) {
      const customerName = input.customerName?.trim() || null;
      const customerRow = db
        .prepare(
          `INSERT INTO customers (name, phone_e164)
           VALUES (?, ?)
           ON CONFLICT(phone_e164) DO UPDATE SET
             name = COALESCE(excluded.name, customers.name),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           RETURNING id`,
        )
        .get(customerName, normalizedPhone) as { id: number };
      customerId = customerRow.id;

      outboxItem = db
        .prepare(
          `INSERT INTO whatsapp_outbox (order_id, phone_e164, status)
           VALUES (?, ?, 'PENDING')
           RETURNING *`,
        )
        .get(orderId, normalizedPhone) as WhatsappOutboxItem;
    }

    db.prepare(
      `UPDATE orders
       SET channel = ?, order_mode = ?, gst_liability = ?, external_aggregator_id = ?,
           business_date = ?, fy_code = ?,
           status = 'SETTLED', invoice_number = ?, customer_id = COALESCE(?, customer_id),
           settled_by_staff_id = ?, settled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(
      channel,
      orderMode,
      gstLiability,
      externalAggregatorId,
      businessDate,
      fyCode,
      invoiceNumber,
      customerId,
      input.staffId,
      orderId,
    );

    deductAutoSaleInventory(db, orderId, input.staffId);

    const kots = db.prepare(`SELECT * FROM kots WHERE order_id = ? ORDER BY id ASC`).all(orderId) as Kot[];
    return {
      order: hydrateOrder(db, orderId),
      kots,
      outboxItem,
    };
  });

  return tx.immediate();
}

/**
 * Voids a SETTLED order by issuing a sequential Credit Note (CN/FY/xxxx),
 * optionally restoring AUTO_SALE stock via VOID_RESTORE stock_movements.
 */
export function voidOrderWithCreditNote(
  db: Database.Database,
  orderId: number,
  reason: string,
  restoreStock: boolean,
  ownerPin: string,
  now?: Date,
): { order: OrderWithItems; creditNote: CreditNote } {
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  const tx = db.transaction((): { order: OrderWithItems; creditNote: CreditNote } => {

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new Error('VOID_REASON_REQUIRED');
    }

    const order = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as Order | undefined;
    if (!order) {
      throw new Error(`ORDER_NOT_FOUND: ${orderId}`);
    }
    if (order.status !== 'SETTLED' || !order.invoice_number) {
      throw new Error('ORDER_NOT_SETTLED');
    }

    const settings = getSettingsMap(db);
    const cutoffHour = getCutoffHour(settings);
    const effectiveNow = now ?? new Date();
    const cnBusinessDate = computeBusinessDate(effectiveNow, cutoffHour);
    const cnFyCode = computeFyCode(cnBusinessDate);
    const cnPrefix = settings.credit_note_prefix || 'CN';
    const cnSeq = nextCounter(db, `CN_${cnFyCode}`);
    const creditNoteNumber = formatDocumentNumber(cnPrefix, cnFyCode, cnSeq);

    db.prepare(`UPDATE orders SET status = 'VOIDED' WHERE id = ?`).run(orderId);

    const cnRow = db
      .prepare(
        `INSERT INTO credit_notes (
           credit_note_number, fy_code, business_date, original_order_id, original_invoice_number,
           amount_paise, taxable_paise, cgst_paise, sgst_paise, reason, restore_stock, approved_by_staff_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`,
      )
      .get(
        creditNoteNumber,
        cnFyCode,
        cnBusinessDate,
        order.id,
        order.invoice_number,
        order.total_paise,
        order.taxable_paise,
        order.cgst_paise,
        order.sgst_paise,
        trimmedReason,
        restoreStock ? 1 : 0,
        owner.id,
      ) as CreditNoteRow;

    if (restoreStock) {
      const deductions = db
        .prepare(
          `SELECT inventory_item_id, SUM(-qty_delta) AS qty_to_restore, MAX(unit_cost_paise) AS unit_cost_paise
           FROM stock_movements
           WHERE reference_order_id = ? AND movement_type = 'SALE_DEDUCTION'
           GROUP BY inventory_item_id`,
        )
        .all(order.id) as Array<{ inventory_item_id: number; qty_to_restore: number; unit_cost_paise: number }>;

      const selectRestoreInv = db.prepare(
        `SELECT current_qty FROM inventory_items WHERE id = ? AND is_active = 1`,
      );
      const restoreInv = db.prepare(
        `UPDATE inventory_items
         SET current_qty = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND is_active = 1`,
      );
      const insertRestoreMovement = db.prepare(
        `INSERT INTO stock_movements (
           inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id
         ) VALUES (?, 'VOID_RESTORE', ?, ?, ?, ?, ?)`,
      );

      for (const row of deductions) {
        const restoreQty = roundQty(row.qty_to_restore);
        if (restoreQty <= 0) continue;
        const inv = selectRestoreInv.get(row.inventory_item_id) as { current_qty: number } | undefined;
        if (!inv) continue;
        const nextQty = roundQty(inv.current_qty + restoreQty);
        const res = restoreInv.run(nextQty, row.inventory_item_id);
        if (res.changes === 0) continue;
        insertRestoreMovement.run(
          row.inventory_item_id,
          restoreQty,
          row.unit_cost_paise,
          order.id,
          `Void restore for ${creditNoteNumber}`,
          owner.id,
        );
      }
    }

    return {
      order: hydrateOrder(db, order.id),
      creditNote: {
        ...cnRow,
        restore_stock: cnRow.restore_stock === 1,
      },
    };
  });

  return tx.immediate();
}

/**
 * Launch-day reset: deletes all transactional order/KOT/payment/credit_note/outbox rows
 * and resets order/token/KOT/CN counters while preserving menu, settings, staff, and inventory quantities.
 */
export function resetTestOrdersForLaunchDay(db: Database.Database, ownerPin: string): void {
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  const tx = db.transaction(() => {

    db.prepare(`DELETE FROM credit_notes`).run();
    db.prepare(`DELETE FROM whatsapp_outbox`).run();
    db.prepare(`DELETE FROM payments`).run();
    db.prepare(`DELETE FROM kots`).run();
    db.prepare(`DELETE FROM order_item_addons`).run();
    db.prepare(`DELETE FROM order_items`).run();
    db.prepare(`DELETE FROM stock_movements WHERE reference_order_id IS NOT NULL`).run();
    db.prepare(`DELETE FROM orders`).run();
    db.prepare(
      `DELETE FROM counters
       WHERE counter_key LIKE 'TOK_%'
          OR counter_key LIKE 'KOT_%'
          OR counter_key LIKE 'INV_%'
          OR counter_key LIKE 'AGG_%'
          OR counter_key LIKE 'CN_%'`,
    ).run();
  });

  tx.immediate();
}
