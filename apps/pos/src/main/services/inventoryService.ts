import type Database from 'better-sqlite3';
import type {
  InventoryItem,
  InventoryUnit,
  StockMovement,
  TrackingMode,
} from '@retro/shared';
import { verifyOwnerPin } from './authService';

export interface InventorySummary {
  items: InventoryItem[];
  totalStockWorthPaise: number;
  lowStockCount: number;
}

export interface RecordStockMovementInput {
  inventoryItemId: number;
  movementType: 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT';
  qty: number;
  unitCostPaise?: number;
  note?: string;
  ownerPin: string;
}

export interface UpsertInventoryItemInput {
  id?: number;
  name: string;
  unit: InventoryUnit;
  currentQty?: number;
  unitCostPaise: number;
  lowStockThreshold: number;
  trackingMode: TrackingMode;
  isActive?: boolean;
  ownerPin: string;
}

interface InventoryRow {
  id: number;
  name: string;
  unit: InventoryUnit;
  current_qty: number;
  unit_cost_paise: number;
  low_stock_threshold: number;
  tracking_mode: TrackingMode;
  is_active: number;
  updated_at: string;
}

function mapInventoryRow(row: InventoryRow): InventoryItem {
  return {
    ...row,
    current_qty: roundQty(row.current_qty),
    low_stock_threshold: roundQty(row.low_stock_threshold),
    is_active: row.is_active === 1,
  };
}

function roundQty(qty: number): number {
  return Math.round(qty * 1e6) / 1e6;
}

function requireOwner(db: Database.Database, ownerPin: string): number {
  const owner = verifyOwnerPin(db, ownerPin);
  if (!owner) {
    throw new Error('INVALID_OWNER_PIN');
  }
  return owner.id;
}

/**
 * Returns active inventory items sorted by name along with total stock worth (in paise) and low-stock count.
 */
export function getInventorySummary(db: Database.Database): InventorySummary {
  const rows = db
    .prepare(
      `SELECT id, name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active, updated_at
       FROM inventory_items
       WHERE is_active = 1
       ORDER BY name ASC`,
    )
    .all() as InventoryRow[];

  const items = rows.map(mapInventoryRow);
  let worthSum = 0;
  let lowStockCount = 0;

  for (const item of items) {
    const effectiveQty = Math.max(0, item.current_qty);
    worthSum += effectiveQty * item.unit_cost_paise;
    if (item.current_qty <= item.low_stock_threshold) {
      lowStockCount += 1;
    }
  }

  return {
    items,
    totalStockWorthPaise: Math.round(worthSum),
    lowStockCount,
  };
}

/**
 * Records an owner-authorized stock movement (PURCHASE, WASTAGE, or ADJUSTMENT) and updates inventory qty/cost.
 */
export function recordStockMovement(
  db: Database.Database,
  input: RecordStockMovementInput,
): { item: InventoryItem; movement: StockMovement } {
  const ownerId = requireOwner(db, input.ownerPin);
  const tx = db.transaction((): { item: InventoryItem; movement: StockMovement } => {

    if (!Number.isFinite(input.qty)) {
      throw new Error('INVALID_MOVEMENT_QTY');
    }

    const existing = db
      .prepare(
        `SELECT id, name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active, updated_at
         FROM inventory_items
         WHERE id = ? AND is_active = 1`,
      )
      .get(input.inventoryItemId) as InventoryRow | undefined;

    if (!existing) {
      throw new Error(`INVENTORY_ITEM_NOT_FOUND: ${input.inventoryItemId}`);
    }

    let qtyDelta: number;
    let nextUnitCostPaise = existing.unit_cost_paise;

    if (input.movementType === 'PURCHASE') {
      if (input.qty <= 0) {
        throw new Error('PURCHASE_QTY_MUST_BE_POSITIVE');
      }
      qtyDelta = roundQty(input.qty);
      if (qtyDelta === 0) {
        throw new Error('INVALID_MOVEMENT_QTY');
      }
      if (input.unitCostPaise !== undefined) {
        if (!Number.isFinite(input.unitCostPaise) || input.unitCostPaise < 0) {
          throw new Error('INVALID_UNIT_COST');
        }
        nextUnitCostPaise = Math.round(input.unitCostPaise);
      }
    } else if (input.movementType === 'WASTAGE') {
      if (input.qty <= 0) {
        throw new Error('WASTAGE_QTY_MUST_BE_POSITIVE');
      }
      const rounded = roundQty(input.qty);
      if (rounded === 0) {
        throw new Error('INVALID_MOVEMENT_QTY');
      }
      qtyDelta = -rounded;
    } else if (input.movementType === 'ADJUSTMENT') {
      if (input.qty === 0) {
        throw new Error('ADJUSTMENT_QTY_NON_ZERO');
      }
      qtyDelta = roundQty(input.qty);
      if (qtyDelta === 0) {
        throw new Error('ADJUSTMENT_QTY_NON_ZERO');
      }
    } else {
      throw new Error(`UNSUPPORTED_MOVEMENT_TYPE: ${String(input.movementType)}`);
    }

    const nextQty = roundQty(existing.current_qty + qtyDelta);
    if (nextQty < 0) {
      throw new Error('INSUFFICIENT_STOCK');
    }

    const updatedRow = db
      .prepare(
        `UPDATE inventory_items
         SET current_qty = ?,
             unit_cost_paise = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?
         RETURNING id, name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active, updated_at`,
      )
      .get(nextQty, nextUnitCostPaise, existing.id) as InventoryRow;

    const movement = db
      .prepare(
        `INSERT INTO stock_movements (
           inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id
         ) VALUES (?, ?, ?, ?, NULL, ?, ?)
         RETURNING id, inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id, created_at`,
      )
      .get(
        existing.id,
        input.movementType,
        qtyDelta,
        nextUnitCostPaise,
        input.note?.trim() || null,
        ownerId,
      ) as StockMovement;

    return {
      item: mapInventoryRow(updatedRow),
      movement,
    };
  });

  return tx.immediate();
}

function updateExistingInventoryItem(
  db: Database.Database,
  id: number,
  params: {
    name: string;
    unit: InventoryUnit;
    unitCostPaise: number;
    lowStockThreshold: number;
    trackingMode: TrackingMode;
    isActive?: boolean;
    currentQty?: number;
  },
): InventoryItem {
  const nextIsActive = params.isActive === false ? 0 : 1;
  const updated = db
    .prepare(
      `UPDATE inventory_items
       SET name = ?,
           unit = ?,
           current_qty = COALESCE(?, current_qty),
           unit_cost_paise = ?,
           low_stock_threshold = ?,
           tracking_mode = ?,
           is_active = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?
       RETURNING id, name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active, updated_at`,
    )
    .get(
      params.name,
      params.unit,
      params.currentQty ?? null,
      params.unitCostPaise,
      params.lowStockThreshold,
      params.trackingMode,
      nextIsActive,
      id,
    ) as InventoryRow;

  return mapInventoryRow(updated);
}

/**
 * Creates or updates an inventory item in the catalog after verifying the Owner PIN.
 * Existing items never overwrite `current_qty` directly (stock changes must use `recordStockMovement`).
 */
export function upsertInventoryItem(
  db: Database.Database,
  input: UpsertInventoryItemInput,
): InventoryItem {
  const ownerId = requireOwner(db, input.ownerPin);
  const tx = db.transaction((): InventoryItem => {

    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error('INVENTORY_NAME_REQUIRED');
    }
    if (!Number.isFinite(input.unitCostPaise) || input.unitCostPaise < 0) {
      throw new Error('INVALID_UNIT_COST');
    }
    if (!Number.isFinite(input.lowStockThreshold) || input.lowStockThreshold < 0) {
      throw new Error('INVALID_LOW_STOCK_THRESHOLD');
    }
    if (input.currentQty !== undefined && (!Number.isFinite(input.currentQty) || input.currentQty < 0)) {
      throw new Error('INVALID_CURRENT_QTY');
    }

    const unitCostPaise = Math.round(input.unitCostPaise);
    const lowStockThreshold = roundQty(input.lowStockThreshold);

    if (input.id !== undefined) {
      const existing = db
        .prepare(`SELECT id FROM inventory_items WHERE id = ?`)
        .get(input.id) as { id: number } | undefined;

      if (!existing) {
        throw new Error(`INVENTORY_ITEM_NOT_FOUND: ${input.id}`);
      }

      const dupByName = db
        .prepare(`SELECT id FROM inventory_items WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ?`)
        .get(trimmedName, input.id) as { id: number } | undefined;
      if (dupByName) {
        throw new Error(`INVENTORY_ITEM_ALREADY_EXISTS: ${trimmedName}`);
      }

      return updateExistingInventoryItem(db, existing.id, {
        name: trimmedName,
        unit: input.unit,
        unitCostPaise,
        lowStockThreshold,
        trackingMode: input.trackingMode,
        isActive: input.isActive,
      });
    }

    const existingByName = db
      .prepare(`SELECT id, is_active, current_qty FROM inventory_items WHERE LOWER(TRIM(name)) = LOWER(?)`)
      .get(trimmedName) as { id: number; is_active: number; current_qty: number } | undefined;

    if (existingByName) {
      if (existingByName.is_active === 1) {
        throw new Error(`INVENTORY_ITEM_ALREADY_EXISTS: ${trimmedName}`);
      }
      const nextQty = input.currentQty !== undefined ? roundQty(input.currentQty) : undefined;
      const reactivated = updateExistingInventoryItem(db, existingByName.id, {
        name: trimmedName,
        unit: input.unit,
        unitCostPaise,
        lowStockThreshold,
        trackingMode: input.trackingMode,
        isActive: true,
        currentQty: nextQty,
      });
      if (nextQty !== undefined) {
        const delta = roundQty(nextQty - existingByName.current_qty);
        if (delta !== 0) {
          db.prepare(
            `INSERT INTO stock_movements (
               inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id
             ) VALUES (?, 'ADJUSTMENT', ?, ?, NULL, 'Reactivated stock item', ?)`,
          ).run(reactivated.id, delta, unitCostPaise, ownerId);
        }
      }
      return reactivated;
    }

    const initialQty = input.currentQty !== undefined ? roundQty(input.currentQty) : 0;
    const inserted = db
      .prepare(
        `INSERT INTO inventory_items (
           name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, 1)
         RETURNING id, name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode, is_active, updated_at`,
      )
      .get(
        trimmedName,
        input.unit,
        initialQty,
        unitCostPaise,
        lowStockThreshold,
        input.trackingMode,
      ) as InventoryRow;

    if (initialQty > 0) {
      db.prepare(
        `INSERT INTO stock_movements (
           inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id
         ) VALUES (?, 'ADJUSTMENT', ?, ?, NULL, 'Initial stock', ?)`,
      ).run(inserted.id, initialQty, unitCostPaise, ownerId);
    }

    return mapInventoryRow(inserted);
  });

  return tx.immediate();
}
