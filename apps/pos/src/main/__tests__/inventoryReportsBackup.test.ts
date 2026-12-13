import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { runBackupNow } from '../services/backupService';
import {
  getInventorySummary,
  recordStockMovement,
  upsertInventoryItem,
} from '../services/inventoryService';
import {
  saveOpenOrder,
  settleOrder,
  voidOrderWithCreditNote,
} from '../services/orderService';
import {
  exportReportCsv,
  getDailyReport,
  getMonthlyReport,
} from '../services/reportService';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function setupDb() {
  const dir = createTempDir('retro-pos-task4-');
  const db = openDatabase(path.join(dir, 'pos.sqlite'));
  seedDefaultsIfEmpty(db);
  return { db, dir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('inventoryService', () => {
  it('computes Stock Worth as sum(current_qty * unit_cost_paise) after Purchase In, Wastage, and Adjustment, enforcing Owner PIN', () => {
    const { db } = setupDb();
    try {
      const initial = getInventorySummary(db);
      expect(initial.items.length).toBeGreaterThan(0);
      // Verify sorted by name ASC
      const names = initial.items.map((item) => item.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));

      const expectedInitialWorth = Math.round(
        initial.items.reduce((sum, item) => sum + item.current_qty * item.unit_cost_paise, 0),
      );
      expect(initial.totalStockWorthPaise).toBe(expectedInitialWorth);

      // Create a fresh item via upsertInventoryItem (requires owner PIN)
      expect(() =>
        upsertInventoryItem(db, {
          name: 'Belgian Dark Chocolate',
          unit: 'kg',
          currentQty: 2,
          unitCostPaise: 90000,
          lowStockThreshold: 1,
          trackingMode: 'MANUAL',
          ownerPin: '0000', // Cashier PIN must fail
        }),
      ).toThrow('OWNER_PIN_REQUIRED');

      const created = upsertInventoryItem(db, {
        name: 'Belgian Dark Chocolate',
        unit: 'kg',
        currentQty: 2,
        unitCostPaise: 90000,
        lowStockThreshold: 1,
        trackingMode: 'MANUAL',
        ownerPin: '1234',
      });
      expect(created.name).toBe('Belgian Dark Chocolate');
      expect(created.current_qty).toBe(2);
      expect(created.unit_cost_paise).toBe(90000);
      expect(created.is_active).toBe(true);

      // Cashier PIN rejected on stock movement
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'PURCHASE',
          qty: 3,
          unitCostPaise: 95000,
          ownerPin: '0000',
        }),
      ).toThrow('OWNER_PIN_REQUIRED');

      // PURCHASE +3 kg at updated price 95000 paise/kg -> qty becomes 5, cost becomes 95000
      const purchaseRes = recordStockMovement(db, {
        inventoryItemId: created.id,
        movementType: 'PURCHASE',
        qty: 3,
        unitCostPaise: 95000,
        note: 'Supplier invoice #44',
        ownerPin: '1234',
      });
      expect(purchaseRes.item.current_qty).toBe(5);
      expect(purchaseRes.item.unit_cost_paise).toBe(95000);
      expect(purchaseRes.movement.movement_type).toBe('PURCHASE');
      expect(purchaseRes.movement.qty_delta).toBe(3);
      expect(purchaseRes.movement.unit_cost_paise).toBe(95000);

      // WASTAGE -1.5 kg -> qty becomes 3.5, cost remains 95000
      const wastageRes = recordStockMovement(db, {
        inventoryItemId: created.id,
        movementType: 'WASTAGE',
        qty: 1.5,
        note: 'Melted batch',
        ownerPin: '1234',
      });
      expect(wastageRes.item.current_qty).toBe(3.5);
      expect(wastageRes.item.unit_cost_paise).toBe(95000);
      expect(wastageRes.movement.movement_type).toBe('WASTAGE');
      expect(wastageRes.movement.qty_delta).toBe(-1.5);

      // ADJUSTMENT +0.5 kg -> qty becomes 4
      const adjRes = recordStockMovement(db, {
        inventoryItemId: created.id,
        movementType: 'ADJUSTMENT',
        qty: 0.5,
        note: 'Physical audit',
        ownerPin: '1234',
      });
      expect(adjRes.item.current_qty).toBe(4);
      expect(adjRes.movement.qty_delta).toBe(0.5);

      // ADJUSTMENT -1 kg -> qty becomes 3
      const negAdjRes = recordStockMovement(db, {
        inventoryItemId: created.id,
        movementType: 'ADJUSTMENT',
        qty: -1,
        note: 'Spillage recount',
        ownerPin: '1234',
      });
      expect(negAdjRes.item.current_qty).toBe(3);
      expect(negAdjRes.movement.qty_delta).toBe(-1);

      // ADJUSTMENT +1 kg -> qty returns to 4
      recordStockMovement(db, {
        inventoryItemId: created.id,
        movementType: 'ADJUSTMENT',
        qty: 1,
        ownerPin: '1234',
      });

      // Zero adjustment rejected
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'ADJUSTMENT',
          qty: 0,
          ownerPin: '1234',
        }),
      ).toThrow();

      // Update item threshold to trigger lowStockCount when qty <= threshold
      upsertInventoryItem(db, {
        id: created.id,
        name: 'Belgian Dark Chocolate',
        unit: 'kg',
        unitCostPaise: 95000,
        lowStockThreshold: 4,
        trackingMode: 'MANUAL',
        ownerPin: '1234',
      });

      const after = getInventorySummary(db);
      const expectedAfterWorth = Math.round(
        after.items.reduce((sum, item) => sum + Math.max(0, item.current_qty) * item.unit_cost_paise, 0),
      );
      expect(after.totalStockWorthPaise).toBe(expectedAfterWorth);
      // Initial worth + (4 * 95000)
      expect(after.totalStockWorthPaise).toBe(expectedInitialWorth + 4 * 95000);
      expect(after.lowStockCount).toBeGreaterThanOrEqual(1);
    } finally {
      db.close();
    }
  });
});

describe('reportService', () => {
  it('separates Direct CASH + UPI + 5% GST from Swiggy/Zomato AGGREGATOR_PAYOUT, subtracts/lists credit_notes, and exports CSV', () => {
    const { db } = setupDb();
    try {
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const chai = db
        .prepare(`SELECT id, dine_in_price_paise, takeaway_price_paise FROM menu_items WHERE name = 'Masala Chai'`)
        .get() as {
        id: number;
        dine_in_price_paise: number;
        takeaway_price_paise: number;
      };
      const coldCoffee = db.prepare(`SELECT id FROM menu_items WHERE name = 'Classic Cold Coffee'`).get() as {
        id: number;
      };
      const largeVariant = db
        .prepare(`SELECT id, takeaway_price_paise FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Large'`)
        .get(coldCoffee.id) as { id: number; takeaway_price_paise: number };

      const day1 = new Date(2026, 5, 15, 13, 0, 0); // 2026-06-15
      const day2 = new Date(2026, 5, 16, 15, 0, 0); // 2026-06-16 (same month)
      const nextMonth = new Date(2026, 6, 2, 12, 0, 0); // 2026-07-02 (different month)

      // 1. Direct DINE_IN settled with split CASH + UPI
      const d1 = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: chai.id, qty: 2 }],
        payments: [
          { method: 'CASH', amountPaise: chai.dine_in_price_paise },
          { method: 'UPI', amountPaise: chai.dine_in_price_paise },
        ],
      });

      // 2. Direct TAKEAWAY settled with UPI + discount (to be voided later)
      const d2 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: coldCoffee.id, variantId: largeVariant.id, qty: 1 }],
        packagingPaise: 1000,
        discountPaise: 500,
        ownerPin: '1234',
        payments: [{ method: 'UPI', amountPaise: largeVariant.takeaway_price_paise + 1000 - 500 }],
      });

      // 3. Another direct TAKEAWAY settled with CASH + discount on day1 (remains settled)
      const d3 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: chai.id, qty: 1 }],
        discountPaise: 500,
        ownerPin: '1234',
        payments: [{ method: 'CASH', amountPaise: chai.takeaway_price_paise - 500 }],
      });

      // 4. Open table tab on day1 (must NOT be included in settled report)
      saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T4',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: chai.id, qty: 5 }],
      });

      // 5. Swiggy order on day1
      const swiggy = settleOrder(db, {
        channel: 'SWIGGY',
        orderMode: 'AGGREGATOR',
        externalAggregatorId: '4101',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: chai.id, qty: 3 }],
      });

      // 6. Zomato order on day1
      const zomato = settleOrder(db, {
        channel: 'ZOMATO',
        orderMode: 'AGGREGATOR',
        externalAggregatorId: '5202',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: coldCoffee.id, variantId: largeVariant.id, qty: 1 }],
      });

      // Void d2 on day1 -> creates Credit Note and sets d2 status to VOIDED
      const voidRes = voidOrderWithCreditNote(db, d2.order.id, 'Customer cancelled takeaway', false, '1234', day1);

      // 7. Day2 direct order in same month (2026-06-16)
      const dDay2 = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day2,
        items: [{ menuItemId: chai.id, qty: 2 }],
        payments: [{ method: 'UPI', amountPaise: chai.dine_in_price_paise * 2 }],
      });

      // 8. Next month order (2026-07-02) - excluded from June daily & monthly
      settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: nextMonth,
        items: [{ menuItemId: chai.id, qty: 4 }],
        payments: [{ method: 'CASH', amountPaise: chai.dine_in_price_paise * 4 }],
      });

      const daily = getDailyReport(db, '2026-06-15');
      expect(daily.periodType).toBe('DAILY');
      expect(daily.periodValue).toBe('2026-06-15');

      // Direct settled orders on day1 = d1 + d3 (d2 voided, open tab excluded)
      expect(daily.directOrderCount).toBe(2);
      expect(daily.directGrossPaise).toBe(
        d1.order.subtotal_paise + d1.order.packaging_paise + d3.order.subtotal_paise + d3.order.packaging_paise,
      );
      expect(daily.directDiscountPaise).toBe(500);
      expect(daily.directTaxablePaise).toBe(d1.order.taxable_paise + d3.order.taxable_paise);
      expect(daily.directCgstPaise).toBe(d1.order.cgst_paise + d3.order.cgst_paise);
      expect(daily.directSgstPaise).toBe(d1.order.sgst_paise + d3.order.sgst_paise);
      expect(daily.directRoundOffPaise).toBe(d1.order.round_off_paise + d3.order.round_off_paise);
      expect(daily.directTotalPaise).toBe(d1.order.total_paise + d3.order.total_paise);
      expect(daily.cashTotalPaise).toBe(chai.dine_in_price_paise + (chai.takeaway_price_paise - 500));
      expect(daily.upiTotalPaise).toBe(chai.dine_in_price_paise);

      // Aggregator orders on day1
      expect(daily.swiggyOrderCount).toBe(1);
      expect(daily.swiggyTotalPaise).toBe(swiggy.order.total_paise);
      expect(daily.zomatoOrderCount).toBe(1);
      expect(daily.zomatoTotalPaise).toBe(zomato.order.total_paise);
      expect(daily.aggregatorPayoutTotalPaise).toBe(swiggy.order.total_paise + zomato.order.total_paise);

      // Credit notes on day1
      expect(daily.voidedCount).toBe(1);
      expect(daily.creditNoteTotalPaise).toBe(voidRes.creditNote.amount_paise);
      expect(daily.creditNoteTaxablePaise).toBe(voidRes.creditNote.taxable_paise);
      expect(daily.creditNoteCgstPaise).toBe(voidRes.creditNote.cgst_paise);
      expect(daily.creditNoteSgstPaise).toBe(voidRes.creditNote.sgst_paise);
      expect(daily.creditNotes).toHaveLength(1);
      expect(daily.creditNotes[0].credit_note_number).toBe(voidRes.creditNote.credit_note_number);
      expect(daily.netPayableGstPaise).toBe(
        daily.directCgstPaise + daily.directSgstPaise - (daily.creditNoteCgstPaise + daily.creditNoteSgstPaise),
      );

      // Top items on day1 (Masala Chai: 2 + 1 + 3 = 6 qty; Large Cold Coffee: 1 qty from zomato)
      expect(daily.topItems.length).toBeGreaterThanOrEqual(2);
      expect(daily.topItems[0].itemName).toBe('Masala Chai');
      expect(daily.topItems[0].qty).toBe(6);

      // Monthly report includes day1 + day2, excludes July
      const monthly = getMonthlyReport(db, '2026-06');
      expect(monthly.periodType).toBe('MONTHLY');
      expect(monthly.periodValue).toBe('2026-06');
      expect(monthly.directOrderCount).toBe(3);
      expect(monthly.directTotalPaise).toBe(d1.order.total_paise + d3.order.total_paise + dDay2.order.total_paise);
      expect(monthly.upiTotalPaise).toBe(chai.dine_in_price_paise + dDay2.order.total_paise);
      expect(monthly.swiggyOrderCount).toBe(1);
      expect(monthly.zomatoOrderCount).toBe(1);
      expect(monthly.voidedCount).toBe(1);

      // CSV export
      const csv = exportReportCsv(daily);
      expect(csv).toContain('Summary');
      expect(csv).toContain('Channels & Tenders');
      expect(csv).toContain('Credit Notes');
      expect(csv).toContain('Top Items');
      expect(csv).toContain('Masala Chai');
      expect(csv).toContain(voidRes.creditNote.credit_note_number);
    } finally {
      db.close();
    }
  });
});

describe('backupService', () => {
  it('creates a readable SQLite snapshot via db.backup() and prunes backups older than retentionCount', async () => {
    const { db, dir } = setupDb();
    try {
      // Empty backupDir rejected
      await expect(runBackupNow(db, '   ')).rejects.toThrow('BACKUP_DIR_REQUIRED');

      const backupDir = path.join(dir, 'backups');

      // Seed a recognizable order so we can verify snapshot fidelity
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const chai = db
        .prepare(`SELECT id, dine_in_price_paise, takeaway_price_paise FROM menu_items WHERE name = 'Masala Chai'`)
        .get() as {
        id: number;
        dine_in_price_paise: number;
        takeaway_price_paise: number;
      };
      const settled = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: new Date(2026, 5, 15, 12, 0, 0),
        items: [{ menuItemId: chai.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: chai.dine_in_price_paise }],
      });

      // Unrelated file in backupDir must never be deleted by pruning
      fs.mkdirSync(backupDir, { recursive: true });
      const unrelatedFile = path.join(backupDir, 'notes.txt');
      fs.writeFileSync(unrelatedFile, 'keep me');

      const createdPaths: string[] = [];
      for (let i = 0; i < 16; i += 1) {
        const p = await runBackupNow(db, backupDir, 14);
        createdPaths.push(p);
      }

      const latestPath = createdPaths[createdPaths.length - 1];
      expect(path.basename(latestPath)).toMatch(/^retro-pos-\d{8}-\d{6}-\d{3}\.sqlite$/);
      expect(fs.existsSync(latestPath)).toBe(true);
      expect(fs.existsSync(unrelatedFile)).toBe(true);

      // Verify pruning left exactly 14 backup files (the latest 14)
      const remainingBackups = fs
        .readdirSync(backupDir)
        .filter((name) => /^retro-pos-.*\.sqlite$/.test(name))
        .sort();
      expect(remainingBackups).toHaveLength(14);
      expect(remainingBackups).not.toContain(path.basename(createdPaths[0]));
      expect(remainingBackups).not.toContain(path.basename(createdPaths[1]));
      expect(remainingBackups).toContain(path.basename(latestPath));

      // Verify latest backup is a valid, readable SQLite database containing our settled order
      const snapDb = new Database(latestPath, { readonly: true });
      try {
        const snapOrder = snapDb
          .prepare(`SELECT invoice_number, total_paise, status FROM orders WHERE id = ?`)
          .get(settled.order.id) as { invoice_number: string; total_paise: number; status: string } | undefined;
        expect(snapOrder).toEqual({
          invoice_number: settled.order.invoice_number,
          total_paise: settled.order.total_paise,
          status: 'SETTLED',
        });
      } finally {
        snapDb.close();
      }
    } finally {
      db.close();
    }
  });
});
