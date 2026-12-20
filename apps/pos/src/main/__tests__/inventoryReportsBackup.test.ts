import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { getBackupStatus, hasBackupForToday, runBackupNow } from '../services/backupService';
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
      ).toThrow('INVALID_OWNER_PIN');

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

      // Initial creation with currentQty > 0 logs an ADJUSTMENT movement
      const initialMovements = db
        .prepare(`SELECT movement_type, qty_delta, unit_cost_paise FROM stock_movements WHERE inventory_item_id = ?`)
        .all(created.id) as Array<{ movement_type: string; qty_delta: number; unit_cost_paise: number }>;
      expect(initialMovements).toEqual([
        { movement_type: 'ADJUSTMENT', qty_delta: 2, unit_cost_paise: 90000 },
      ]);

      // Cashier PIN rejected on stock movement
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'PURCHASE',
          qty: 3,
          unitCostPaise: 95000,
          ownerPin: '0000',
        }),
      ).toThrow('INVALID_OWNER_PIN');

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

      // M5: Wastage or negative adjustment larger than current_qty (4) is rejected with INSUFFICIENT_STOCK
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'WASTAGE',
          qty: 5,
          ownerPin: '1234',
        }),
      ).toThrow('INSUFFICIENT_STOCK');
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'ADJUSTMENT',
          qty: -4.1,
          ownerPin: '1234',
        }),
      ).toThrow('INSUFFICIENT_STOCK');

      // Sub-1e-6 movements rejected
      expect(() =>
        recordStockMovement(db, {
          inventoryItemId: created.id,
          movementType: 'PURCHASE',
          qty: 0.0000001,
          ownerPin: '1234',
        }),
      ).toThrow('INVALID_MOVEMENT_QTY');

      // Case-insensitive duplicate name rejected on edit
      expect(() =>
        upsertInventoryItem(db, {
          id: created.id,
          name: '  full cream milk  ',
          unit: 'kg',
          unitCostPaise: 95000,
          lowStockThreshold: 4,
          trackingMode: 'MANUAL',
          ownerPin: '1234',
        }),
      ).toThrow('INVENTORY_ITEM_ALREADY_EXISTS');

      // Update item threshold to trigger lowStockCount when qty <= threshold
      // Passing currentQty on an existing item must NOT overwrite current_qty without a stock_movement
      const editedExisting = upsertInventoryItem(db, {
        id: created.id,
        name: 'Belgian Dark Chocolate',
        unit: 'kg',
        currentQty: 999,
        unitCostPaise: 95000,
        lowStockThreshold: 4,
        trackingMode: 'MANUAL',
        ownerPin: '1234',
      });
      expect(editedExisting.current_qty).toBe(4);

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
      const tea = db
        .prepare(`SELECT id, dine_in_price_paise, takeaway_price_paise FROM menu_items WHERE name = 'Tea'`)
        .get() as {
        id: number;
        dine_in_price_paise: number;
        takeaway_price_paise: number;
      };
      const clubSandwich = db.prepare(`SELECT id FROM menu_items WHERE name = 'Club Sandwich'`).get() as {
        id: number;
      };
      const nonVegVariant = db
        .prepare(`SELECT id, takeaway_price_paise FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Non-Veg'`)
        .get(clubSandwich.id) as { id: number; takeaway_price_paise: number };

      const day1 = new Date(2026, 5, 15, 13, 0, 0); // 2026-06-15
      const day2 = new Date(2026, 5, 16, 15, 0, 0); // 2026-06-16 (same month)
      const nextMonth = new Date(2026, 6, 2, 12, 0, 0); // 2026-07-02 (different month)

      // 1. Direct DINE_IN settled with split CASH + UPI (2 * 1500 = 3000)
      const d1 = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: tea.id, qty: 2 }],
        payments: [
          { method: 'CASH', amountPaise: tea.dine_in_price_paise },
          { method: 'UPI', amountPaise: tea.dine_in_price_paise },
        ],
      });

      // 2. Direct TAKEAWAY settled with UPI + discount (13900 + 1000 - 500 = 14400, to be voided)
      const d2 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: clubSandwich.id, variantId: nonVegVariant.id, qty: 1 }],
        packagingPaise: 1000,
        discountPaise: 500,
        ownerPin: '1234',
        payments: [{ method: 'UPI', amountPaise: nonVegVariant.takeaway_price_paise + 1000 - 500 }],
      });

      // 3. Another direct TAKEAWAY settled with CASH + discount on day1 (1500 - 500 = 1000)
      const d3 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: tea.id, qty: 1 }],
        discountPaise: 500,
        ownerPin: '1234',
        payments: [{ method: 'CASH', amountPaise: tea.takeaway_price_paise - 500 }],
      });

      // 4. Open table tab on day1 (must NOT be included in settled report)
      saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T4',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: tea.id, qty: 5 }],
      });

      // 5. Swiggy order on day1
      const swiggy = settleOrder(db, {
        channel: 'SWIGGY',
        orderMode: 'AGGREGATOR',
        externalAggregatorId: '4101',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: tea.id, qty: 3 }],
      });

      // 6. Zomato order on day1
      const zomato = settleOrder(db, {
        channel: 'ZOMATO',
        orderMode: 'AGGREGATOR',
        externalAggregatorId: '5202',
        staffId: cashier.id,
        now: day1,
        items: [{ menuItemId: clubSandwich.id, variantId: nonVegVariant.id, qty: 1 }],
      });

      // Void d2 on day1 -> creates Credit Note and sets d2 status to VOIDED
      const voidRes = voidOrderWithCreditNote(db, d2.order.id, 'Customer cancelled takeaway', false, '1234', day1);

      // 7. Day2 direct order in same month (2026-06-16)
      const dDay2 = settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day2,
        items: [{ menuItemId: tea.id, qty: 2 }],
        payments: [{ method: 'UPI', amountPaise: tea.dine_in_price_paise * 2 }],
      });

      // 8. Next month order (2026-07-02) - excluded from June daily & monthly
      settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: nextMonth,
        items: [{ menuItemId: tea.id, qty: 4 }],
        payments: [{ method: 'CASH', amountPaise: tea.dine_in_price_paise * 4 }],
      });

      const daily = getDailyReport(db, '2026-06-15');
      expect(daily.periodType).toBe('DAILY');
      expect(daily.periodValue).toBe('2026-06-15');

      // Gross-Invoiced-minus-Credit-Notes model:
      // d1: taxable 2857, cgst 71, sgst 72, total 3000
      // d2: taxable 13714, cgst 343, sgst 343, total 14400 (voided via CN)
      // d3: taxable 952, cgst 24, sgst 24, total 1000
      expect(daily.directOrderCount).toBe(3);
      expect(daily.directGrossPaise).toBe(19400);
      expect(daily.directDiscountPaise).toBe(1000);
      expect(daily.directTaxablePaise).toBe(17523);
      expect(daily.directCgstPaise).toBe(438);
      expect(daily.directSgstPaise).toBe(439);
      expect(daily.directRoundOffPaise).toBe(0);
      expect(daily.directTotalPaise).toBe(18400);
      expect(daily.cashTotalPaise).toBe(2500);
      expect(daily.upiTotalPaise).toBe(15900);
      expect(daily.cardTotalPaise).toBe(0);

      // Aggregator orders on day1
      expect(daily.swiggyOrderCount).toBe(1);
      expect(daily.swiggyTotalPaise).toBe(swiggy.order.total_paise);
      expect(daily.zomatoOrderCount).toBe(1);
      expect(daily.zomatoTotalPaise).toBe(zomato.order.total_paise);
      expect(daily.aggregatorPayoutTotalPaise).toBe(swiggy.order.total_paise + zomato.order.total_paise);

      // Credit notes on day1 (d2 voided same day -> deducts d2's GST once, leaving exact d1 + d3 GST = 191 paise)
      expect(daily.voidedCount).toBe(1);
      expect(daily.creditNoteTotalPaise).toBe(14400);
      expect(daily.directCreditNoteTotalPaise).toBe(14400);
      expect(daily.aggregatorCreditNoteTotalPaise).toBe(0);
      expect(daily.creditNoteTaxablePaise).toBe(13714);
      expect(daily.creditNoteCgstPaise).toBe(343);
      expect(daily.creditNoteSgstPaise).toBe(343);
      expect(daily.creditNotes).toHaveLength(1);
      expect(daily.creditNotes[0].credit_note_number).toBe(voidRes.creditNote.credit_note_number);
      expect(daily.netPayableGstPaise).toBe(191);

      // Top items on day1 exclude VOIDED orders (Tea: 2+1+3=6; Club Sandwich: 1 Zomato only, voided d2 excluded)
      expect(daily.topItems.length).toBe(2);
      expect(daily.topItems[0].itemName).toBe('Tea');
      expect(daily.topItems[0].qty).toBe(6);
      expect(daily.topItems[1].itemName).toContain('Club Sandwich');
      expect(daily.topItems[1].qty).toBe(1);

      // Monthly report includes day1 + day2, excludes July
      const monthly = getMonthlyReport(db, '2026-06');
      expect(monthly.periodType).toBe('MONTHLY');
      expect(monthly.periodValue).toBe('2026-06');
      expect(monthly.directOrderCount).toBe(4);
      expect(monthly.directTotalPaise).toBe(18400 + dDay2.order.total_paise);
      expect(monthly.upiTotalPaise).toBe(15900 + dDay2.order.total_paise);
      expect(monthly.swiggyOrderCount).toBe(1);
      expect(monthly.zomatoOrderCount).toBe(1);
      expect(monthly.voidedCount).toBe(1);
      expect(monthly.netPayableGstPaise).toBe(191 + dDay2.order.cgst_paise + dDay2.order.sgst_paise);

      // Rejects impossible calendar dates
      expect(() => getDailyReport(db, '2026-02-31')).toThrow('INVALID_BUSINESS_DATE');
      expect(() => getMonthlyReport(db, '2026-13')).toThrow('INVALID_YEAR_MONTH');

      // CSV export with custom symbol & updated labels
      const csv = exportReportCsv(daily, '₹');
      expect(csv).toContain('Summary');
      expect(csv).toContain('Direct Invoiced Orders');
      expect(csv).toContain('Direct Card');
      expect(csv).toContain('Direct Credit Notes');
      expect(csv).toContain('Net Direct Sales,₹40.00');
      expect(csv).toContain('Aggregator Credit Notes');
      expect(csv).toContain('₹');
      expect(csv).toContain('Channels & Tenders');
      expect(csv).toContain('Credit Notes');
      expect(csv).toContain('Top Items');
      expect(csv).toContain('Tea');
      expect(csv).toContain(voidRes.creditNote.credit_note_number);
    } finally {
      db.close();
    }
  });

  it('neutralizes CSV formula injection characters (=, +, -, @, tab, CR) in exportReportCsv', () => {
    const csv = exportReportCsv({
      periodType: 'DAILY',
      periodValue: '2026-06-15',
      directOrderCount: 1,
      directGrossPaise: 10000,
      directDiscountPaise: 0,
      directTaxablePaise: 9524,
      directCgstPaise: 238,
      directSgstPaise: 238,
      directRoundOffPaise: 0,
      directTotalPaise: 10000,
      cashTotalPaise: 10000,
      upiTotalPaise: 0,
      cardTotalPaise: 0,
      swiggyOrderCount: 0,
      swiggyTotalPaise: 0,
      zomatoOrderCount: 0,
      zomatoTotalPaise: 0,
      aggregatorPayoutTotalPaise: 0,
      voidedCount: 1,
      creditNoteTotalPaise: 10000,
      directCreditNoteTotalPaise: 10000,
      aggregatorCreditNoteTotalPaise: 0,
      creditNoteTaxablePaise: 9524,
      creditNoteCgstPaise: 238,
      creditNoteSgstPaise: 238,
      netPayableGstPaise: 0,
      creditNotes: [
        {
          id: 1,
          credit_note_number: 'CN/26-27/0001',
          fy_code: '26-27',
          business_date: '2026-06-15',
          original_order_id: 1,
          original_invoice_number: 'RC/26-27/0001',
          amount_paise: 10000,
          taxable_paise: 9524,
          cgst_paise: 238,
          sgst_paise: 238,
          reason: '=CMD|" /C calc"!A0',
          restore_stock: false,
          approved_by_staff_id: 1,
          created_at: '2026-06-15T12:00:00.000Z',
        },
      ],
      topItems: [
        { menuItemId: 1, variantId: null, itemName: '+SUM(1,1)', qty: 1, revenuePaise: 10000 },
        { menuItemId: 2, variantId: null, itemName: '-2+3', qty: 1, revenuePaise: 10000 },
        { menuItemId: 3, variantId: null, itemName: '@HYPERLINK("http://evil")', qty: 1, revenuePaise: 10000 },
        { menuItemId: 4, variantId: null, itemName: '\t=1+1', qty: 1, revenuePaise: 10000 },
        { menuItemId: 5, variantId: null, itemName: '\r=1+1', qty: 1, revenuePaise: 10000 },
        { menuItemId: 6, variantId: null, itemName: '  =1+1', qty: 1, revenuePaise: 10000 },
        { menuItemId: 7, variantId: null, itemName: '\n=1+1', qty: 1, revenuePaise: 10000 },
        { menuItemId: 8, variantId: null, itemName: ' \t+SUM(1,1)', qty: 1, revenuePaise: 10000 },
      ],
    });

    expect(csv).toContain('"\'=CMD|"" /C calc""!A0"');
    expect(csv).toContain("'+SUM(1,1)");
    expect(csv).toContain("'-2+3");
    expect(csv).toContain('"\'@HYPERLINK(""http://evil"")"');
    expect(csv).toContain("'\t=1+1");
    expect(csv).toContain('"\'\r=1+1"');
    expect(csv).toContain("'  =1+1");
    expect(csv).toContain('"\'\n=1+1"');
    expect(csv).toContain("' \t+SUM(1,1)");
  });

  it('subtracts line-level discounts from Top Selling Items revenuePaise and excludes aggregator voids from creditNoteTaxablePaise', () => {
    const { db } = setupDb();
    try {
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const tea = db
        .prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE name = 'Tea'`)
        .get() as { id: number; dine_in_price_paise: number };

      const day = new Date(2026, 5, 20, 14, 0, 0);

      // Direct order with item-level discount (2 * 1500 - 400 = 2600 net line revenue)
      settleOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: day,
        items: [{ menuItemId: tea.id, qty: 2, discountPaise: 400 }],
        ownerPin: '1234',
        payments: [{ method: 'CASH', amountPaise: tea.dine_in_price_paise * 2 - 400 }],
      });

      // Swiggy order subsequently voided via credit note (Sec 9(5) must not pollute creditNoteTaxablePaise)
      const swiggy = settleOrder(db, {
        channel: 'SWIGGY',
        orderMode: 'AGGREGATOR',
        externalAggregatorId: '8801',
        staffId: cashier.id,
        now: day,
        items: [{ menuItemId: tea.id, qty: 1 }],
      });
      voidOrderWithCreditNote(db, swiggy.order.id, 'Swiggy cancelled', false, '1234', day);

      const report = getDailyReport(db, '2026-06-20');
      expect(report.topItems).toHaveLength(1);
      expect(report.topItems[0].itemName).toBe('Tea');
      expect(report.topItems[0].qty).toBe(2);
      expect(report.topItems[0].revenuePaise).toBe(tea.dine_in_price_paise * 2 - 400);

      expect(report.aggregatorCreditNoteTotalPaise).toBe(swiggy.order.total_paise);
      expect(report.directCreditNoteTotalPaise).toBe(0);
      expect(report.creditNoteTotalPaise).toBe(swiggy.order.total_paise);
      expect(report.creditNoteTaxablePaise).toBe(0);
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
      const tea = db
        .prepare(`SELECT id, dine_in_price_paise, takeaway_price_paise FROM menu_items WHERE name = 'Tea'`)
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
        items: [{ menuItemId: tea.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: tea.dine_in_price_paise }],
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

      const status = getBackupStatus(backupDir);
      expect(status.count).toBe(14);
      expect(status.lastBackupPath).toBe(latestPath);
      expect(status.lastBackupAt).toBeTruthy();
      expect(getBackupStatus('')).toEqual({ lastBackupAt: null, lastBackupPath: null, count: 0 });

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

  it('ignores 0-byte backups in hasBackupForToday and getBackupStatus', () => {
    const { db, dir } = setupDb();
    try {
      const backupDir = path.join(dir, 'backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const date = new Date(2026, 11, 20, 10, 0, 0);
      const emptyToday = path.join(backupDir, 'retro-pos-20261220-000000-000.sqlite');
      fs.writeFileSync(emptyToday, Buffer.alloc(0));

      expect(hasBackupForToday(backupDir, date)).toBe(false);
      expect(getBackupStatus(backupDir)).toEqual({ lastBackupAt: null, lastBackupPath: null, count: 0 });

      const validToday = path.join(backupDir, 'retro-pos-20261220-010000-000.sqlite');
      fs.writeFileSync(validToday, Buffer.from('sqlite-bytes'));

      expect(hasBackupForToday(backupDir, date)).toBe(true);
      expect(getBackupStatus(backupDir).count).toBe(1);
      expect(getBackupStatus(backupDir).lastBackupPath).toBe(validToday);
    } finally {
      db.close();
    }
  });

  it('retries transient cloud-sync locks on rename/unlink and fails fast on non-transient errors', async () => {
    const { db, dir } = setupDb();
    try {
      const backupDir = path.join(dir, 'backups');
      const realRename = fs.renameSync.bind(fs);
      let renameCalls = 0;
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        renameCalls += 1;
        if (renameCalls <= 2) {
          const err = Object.assign(new Error('file locked'), { code: 'EBUSY' });
          throw err;
        }
        return realRename(oldPath, newPath);
      });
      const firstPath = await runBackupNow(db, backupDir, 1);
      expect(fs.existsSync(firstPath)).toBe(true);
      expect(renameCalls).toBe(3);
      renameSpy.mockRestore();

      // Persistent lock on stale file during pruning must not fail the newly committed backup
      const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
        throw Object.assign(new Error('sync lock'), { code: 'EPERM' });
      });
      const secondPath = await runBackupNow(db, backupDir, 1);
      expect(fs.existsSync(secondPath)).toBe(true);
      unlinkSpy.mockRestore();

      // Non-transient error (ENOSPC) fails immediately without retries
      let nonTransientCalls = 0;
      const nospcSpy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        nonTransientCalls += 1;
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      });
      await expect(runBackupNow(db, backupDir, 1)).rejects.toThrow('no space');
      expect(nonTransientCalls).toBe(1);
      nospcSpy.mockRestore();
    } finally {
      db.close();
    }
  });
});
