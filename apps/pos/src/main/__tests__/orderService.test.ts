import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { updateStaffPin, verifyOwnerPin, verifyPin } from '../services/authService';
import {
  cancelKotItem,
  moveOrMergeTable,
  resetTestOrdersForLaunchDay,
  saveOpenOrder,
  settleOrder,
  voidOrderWithCreditNote,
} from '../services/orderService';

const tempDirs: string[] = [];

function setupDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pos-order-'));
  tempDirs.push(dir);
  const db = openDatabase(path.join(dir, 'pos.sqlite'));
  seedDefaultsIfEmpty(db);
  return db;
}

function getIds(db: ReturnType<typeof setupDb>) {
  const owner = db.prepare(`SELECT id FROM staff_users WHERE role = 'OWNER'`).get() as { id: number };
  const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
  const water = db.prepare(`SELECT id, stock_item_id FROM menu_items WHERE name = 'Mineral Water 1L'`).get() as {
    id: number;
    stock_item_id: number;
  };
  const coke = db.prepare(`SELECT id, stock_item_id FROM menu_items WHERE name = 'Coca-Cola 250ml'`).get() as {
    id: number;
    stock_item_id: number;
  };
  const coldCoffee = db.prepare(`SELECT id FROM menu_items WHERE name = 'Classic Cold Coffee'`).get() as { id: number };
  const coldCoffeeLarge = db
    .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Large'`)
    .get(coldCoffee.id) as { id: number };
  const extraEspresso = db.prepare(`SELECT id FROM addons WHERE name = 'Extra Espresso Shot'`).get() as { id: number };
  const masalaChai = db.prepare(`SELECT id FROM menu_items WHERE name = 'Masala Chai'`).get() as { id: number };

  return {
    ownerId: owner.id,
    cashierId: cashier.id,
    water,
    coke,
    coldCoffeeId: coldCoffee.id,
    coldCoffeeLargeId: coldCoffeeLarge.id,
    extraEspressoId: extraEspresso.id,
    masalaChaiId: masalaChai.id,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('authService', () => {
  it('verifies staff PINs, enforces OWNER role on verifyOwnerPin, omits pin_hash, and updates PINs', () => {
    const db = setupDb();
    try {
      const cashierSession = verifyPin(db, '0000');
      expect(cashierSession).toMatchObject({ name: 'Cashier', role: 'CASHIER' });

      const ownerSession = verifyPin(db, '1234');
      expect(ownerSession).toMatchObject({ name: 'Owner', role: 'OWNER' });

      expect(verifyPin(db, '9999')).toBeNull();

      // Cashier PIN must NOT satisfy verifyOwnerPin
      expect(verifyOwnerPin(db, '0000')).toBeNull();

      const ownerUser = verifyOwnerPin(db, '1234');
      expect(ownerUser).not.toBeNull();
      expect(ownerUser?.role).toBe('OWNER');
      expect(ownerUser?.is_active).toBe(true);
      expect(ownerUser?.pin_hash).toBeUndefined();

      // Inactive owner cannot verify
      db.prepare(`UPDATE staff_users SET is_active = 0 WHERE id = ?`).run(ownerUser!.id);
      expect(verifyOwnerPin(db, '1234')).toBeNull();
      db.prepare(`UPDATE staff_users SET is_active = 1 WHERE id = ?`).run(ownerUser!.id);

      // Update cashier PIN requires valid owner PIN
      expect(() => updateStaffPin(db, cashierSession!.staffId, '5678', '0000')).toThrow();
      updateStaffPin(db, cashierSession!.staffId, '5678', '1234');
      expect(verifyPin(db, '0000')).toBeNull();
      expect(verifyPin(db, '5678')).toMatchObject({ staffId: cashierSession!.staffId, role: 'CASHIER' });
    } finally {
      db.close();
    }
  });
});

describe('orderService lifecycle', () => {
  const bizNow = new Date(2026, 5, 15, 14, 0, 0); // 2026-06-15 14:00 local -> FY 26-27

  it('supports TABLE_TAB incremental KOTs, rejects direct qty reduction below kot_printed_qty, and preserves kot_printed_qty on moveOrMergeTable', () => {
    const db = setupDb();
    try {
      const { cashierId, coldCoffeeId, coldCoffeeLargeId, extraEspressoId, masalaChaiId } = getIds(db);

      // Open T1 with Large Cold Coffee + Extra Espresso Shot (qty 1)
      const t1Initial = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          {
            menuItemId: coldCoffeeId,
            variantId: coldCoffeeLargeId,
            qty: 1,
            notes: 'Less ice',
            addons: [{ addonId: extraEspressoId, qtyPerItem: 1 }],
          },
        ],
      });

      expect(t1Initial.status).toBe('OPEN');
      expect(t1Initial.table_number).toBe('T1');
      expect(t1Initial.daily_token).toBe(1);
      expect(t1Initial.business_date).toBe('2026-06-15');
      expect(t1Initial.fy_code).toBe('26-27');
      expect(t1Initial.items).toHaveLength(1);
      // Large Cold Coffee dine-in 18000 + Extra Espresso 3000 = 21000
      expect(t1Initial.items[0].base_unit_price_paise).toBe(18000);
      expect(t1Initial.items[0].addons_unit_total_paise).toBe(3000);
      expect(t1Initial.items[0].unit_price_paise).toBe(21000);
      expect(t1Initial.items[0].kot_printed_qty).toBe(1);
      expect(t1Initial.items[0].addons).toHaveLength(1);

      // Reject opening another order on occupied T1 without orderId
      expect(() =>
        saveOpenOrder(db, {
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [{ menuItemId: masalaChaiId, qty: 1 }],
        }),
      ).toThrow();

      // Reject invalid table T13
      expect(() =>
        saveOpenOrder(db, {
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T13',
          staffId: cashierId,
          now: bizNow,
          items: [{ menuItemId: masalaChaiId, qty: 1 }],
        }),
      ).toThrow();

      // Incremental KOT: increase Large Cold Coffee to qty 3 (+2) and add Masala Chai (qty 2)
      const t1Updated = saveOpenOrder(db, {
        orderId: t1Initial.id,
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          {
            orderItemId: t1Initial.items[0].id,
            menuItemId: coldCoffeeId,
            variantId: coldCoffeeLargeId,
            qty: 3,
            notes: 'Less ice',
            addons: [{ addonId: extraEspressoId, qtyPerItem: 1 }],
          },
          {
            menuItemId: masalaChaiId,
            qty: 2,
          },
        ],
      });

      expect(t1Updated.items).toHaveLength(2);
      const updatedCoffee = t1Updated.items.find((i) => i.menu_item_id === coldCoffeeId)!;
      const updatedChai = t1Updated.items.find((i) => i.menu_item_id === masalaChaiId)!;
      expect(updatedCoffee.kot_printed_qty).toBe(3);
      expect(updatedChai.kot_printed_qty).toBe(2);

      const t1Kots = db.prepare(`SELECT * FROM kots WHERE order_id = ? ORDER BY id ASC`).all(t1Initial.id) as Array<{
        kot_number_daily: number;
        kot_type: string;
        items_json: string;
      }>;
      expect(t1Kots).toHaveLength(2);
      expect(t1Kots[0].kot_number_daily).toBe(1);
      expect(t1Kots[1].kot_number_daily).toBe(2);
      const secondKotItems = JSON.parse(t1Kots[1].items_json) as Array<{ qty: number; menuItemId: number }>;
      expect(secondKotItems.find((i) => i.menuItemId === coldCoffeeId)?.qty).toBe(2);
      expect(secondKotItems.find((i) => i.menuItemId === masalaChaiId)?.qty).toBe(2);

      // Cannot reduce qty below kot_printed_qty directly via saveOpenOrder
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1Initial.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [
            {
              orderItemId: updatedCoffee.id,
              menuItemId: coldCoffeeId,
              variantId: coldCoffeeLargeId,
              qty: 2,
              notes: 'Less ice',
              addons: [{ addonId: extraEspressoId, qtyPerItem: 1 }],
            },
            {
              orderItemId: updatedChai.id,
              menuItemId: masalaChaiId,
              qty: 2,
            },
          ],
        }),
      ).toThrow();

      // Move T1 to free T4
      const movedToT4 = moveOrMergeTable(db, t1Initial.id, 'T4', cashierId);
      expect(movedToT4.table_number).toBe('T4');
      expect(movedToT4.items.find((i) => i.menu_item_id === coldCoffeeId)?.kot_printed_qty).toBe(3);

      // Open T5 with Masala Chai (qty 1) and merge T4 into T5
      const t5Order = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T5',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: masalaChaiId, qty: 1 }],
      });

      const mergedT5 = moveOrMergeTable(db, movedToT4.id, 'T5', cashierId);
      expect(mergedT5.id).toBe(t5Order.id);
      expect(mergedT5.table_number).toBe('T5');
      expect(db.prepare(`SELECT id FROM orders WHERE id = ?`).get(movedToT4.id)).toBeUndefined();

      const mergedCoffee = mergedT5.items.find((i) => i.menu_item_id === coldCoffeeId)!;
      const mergedChai = mergedT5.items.find((i) => i.menu_item_id === masalaChaiId)!;
      expect(mergedCoffee.qty).toBe(3);
      expect(mergedCoffee.kot_printed_qty).toBe(3);
      expect(mergedChai.qty).toBe(3);
      expect(mergedChai.kot_printed_qty).toBe(3);

      const mergedKots = db.prepare(`SELECT id FROM kots WHERE order_id = ?`).all(mergedT5.id);
      expect(mergedKots).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it('supports TAKEAWAY hold-by-token and respects business_day_cutoff_hour', () => {
    const db = setupDb();
    try {
      const { cashierId, masalaChaiId } = getIds(db);

      // 02:30 AM on 2026-06-15 with cutoff hour 4 -> belongs to 2026-06-14
      const afterMidnightBeforeCutoff = new Date(2026, 5, 15, 2, 30, 0);
      const held = saveOpenOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        now: afterMidnightBeforeCutoff,
        items: [{ menuItemId: masalaChaiId, qty: 2 }],
      });

      expect(held.channel).toBe('TAKEAWAY');
      expect(held.order_mode).toBe('COUNTER_PAY');
      expect(held.table_number).toBeNull();
      expect(held.business_date).toBe('2026-06-14');
      expect(held.daily_token).toBe(1);
      // Masala Chai takeaway price = 5000 + 1000 = 6000 paise
      expect(held.items[0].unit_price_paise).toBe(6000);
      expect(held.subtotal_paise).toBe(12000);
    } finally {
      db.close();
    }
  });

  it('cancelKotItem rejects Cashier PIN, accepts Owner PIN, records CANCEL row in kots, and updates kot_printed_qty', () => {
    const db = setupDb();
    try {
      const { cashierId, masalaChaiId, coldCoffeeId, coldCoffeeLargeId } = getIds(db);

      const openOrder = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T2',
        staffId: cashierId,
        now: bizNow,
        items: [
          { menuItemId: masalaChaiId, qty: 3 },
          { menuItemId: coldCoffeeId, variantId: coldCoffeeLargeId, qty: 1 },
        ],
      });

      const chaiLine = openOrder.items.find((i) => i.menu_item_id === masalaChaiId)!;
      const coffeeLine = openOrder.items.find((i) => i.menu_item_id === coldCoffeeId)!;

      // Rejects Cashier PIN
      expect(() =>
        cancelKotItem(db, openOrder.id, chaiLine.id, 1, 'Guest changed mind', '0000'),
      ).toThrow();

      // Rejects empty reason
      expect(() => cancelKotItem(db, openOrder.id, chaiLine.id, 1, '   ', '1234')).toThrow();

      // Rejects newQty >= kot_printed_qty
      expect(() => cancelKotItem(db, openOrder.id, chaiLine.id, 3, 'No change', '1234')).toThrow();

      // Partial cancel: 3 -> 1 (cancelled delta 2)
      const partialRes = cancelKotItem(db, openOrder.id, chaiLine.id, 1, 'Kitchen delay', '1234');
      expect(partialRes.cancelKot.kot_type).toBe('CANCEL');
      expect(partialRes.cancelKot.cancel_reason).toBe('Kitchen delay');
      const partialCancelPayload = JSON.parse(partialRes.cancelKot.items_json) as Array<{ cancelledQty: number }>;
      expect(partialCancelPayload[0].cancelledQty).toBe(2);

      const updatedChai = partialRes.order.items.find((i) => i.id === chaiLine.id)!;
      expect(updatedChai.qty).toBe(1);
      expect(updatedChai.kot_printed_qty).toBe(1);
      // Subtotal = 1*5000 + 1*18000 = 23000
      expect(partialRes.order.subtotal_paise).toBe(23000);

      // Full cancel of coffeeLine: 1 -> 0 removes row
      const fullRes = cancelKotItem(db, openOrder.id, coffeeLine.id, 0, 'Wrong item', '1234');
      expect(fullRes.order.items).toHaveLength(1);
      expect(fullRes.order.subtotal_paise).toBe(5000);
    } finally {
      db.close();
    }
  });

  it('guards against double-settlement, requires Owner PIN for discounts, splits payments, deducts AUTO_SALE stock, and enqueues WhatsApp outbox', () => {
    const db = setupDb();
    try {
      const { cashierId, water, coke, coldCoffeeId, coldCoffeeLargeId } = getIds(db);

      const openOrder = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T3',
        staffId: cashierId,
        now: bizNow,
        items: [
          { menuItemId: water.id, qty: 2 }, // 2 * 2000 = 4000
          { menuItemId: coke.id, qty: 1 }, // 1 * 4000 = 4000
          { menuItemId: coldCoffeeId, variantId: coldCoffeeLargeId, qty: 1 }, // 18000
        ],
      });

      // Subtotal = 26000; discount = 1000 -> total = 25000
      // Rejects discount without Owner PIN
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          discountPaise: 1000,
          payments: [{ method: 'CASH', amountPaise: 25000 }],
          now: bizNow,
        }),
      ).toThrow();

      // Rejects payment mismatch
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          discountPaise: 1000,
          ownerPin: '1234',
          payments: [{ method: 'CASH', amountPaise: 20000 }],
          now: bizNow,
        }),
      ).toThrow();

      // Valid split CASH + UPI settlement with phone
      const settled = settleOrder(db, {
        orderId: openOrder.id,
        staffId: cashierId,
        discountPaise: 1000,
        ownerPin: '1234',
        payments: [
          { method: 'CASH', amountPaise: 10000, cashTenderedPaise: 15000 },
          { method: 'UPI', amountPaise: 15000, reference: 'UPI-REF-99' },
        ],
        customerPhone: '9876543210',
        customerName: 'Aarav',
        now: bizNow,
      });

      expect(settled.order.status).toBe('SETTLED');
      expect(settled.order.gst_liability).toBe('RESTAURANT_5PCT');
      expect(settled.order.invoice_number).toBe('RC/26-27/0001');
      expect(settled.order.total_paise).toBe(25000);
      expect(settled.order.cgst_paise + settled.order.sgst_paise).toBeGreaterThan(0);
      expect(settled.order.payments).toHaveLength(2);
      expect(settled.order.customer?.phone_e164).toBe('+919876543210');
      expect(settled.outboxItem).not.toBeNull();
      expect(settled.outboxItem?.status).toBe('PENDING');
      expect(settled.outboxItem?.phone_e164).toBe('+919876543210');

      // Stock deducted for Mineral Water (48 -> 46) and Coca-Cola (36 -> 35)
      const waterInv = db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(water.stock_item_id) as {
        current_qty: number;
      };
      const cokeInv = db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coke.stock_item_id) as {
        current_qty: number;
      };
      expect(waterInv.current_qty).toBe(46);
      expect(cokeInv.current_qty).toBe(35);

      // Double settlement guard
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          payments: [{ method: 'CASH', amountPaise: 25000 }],
          now: bizNow,
        }),
      ).toThrow('ORDER_ALREADY_SETTLED');

      // Confirm no duplicate invoice, payment, or stock movement was created
      const invCounter = db.prepare(`SELECT last_value FROM counters WHERE counter_key = 'INV_26-27'`).get() as {
        last_value: number;
      };
      expect(invCounter.last_value).toBe(1);
      const waterInvAfter = db
        .prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`)
        .get(water.stock_item_id) as { current_qty: number };
      expect(waterInvAfter.current_qty).toBe(46);
    } finally {
      db.close();
    }
  });

  it('handles SWIGGY aggregator settlement with AGGREGATOR_SEC_9_5, external_aggregator_id, AGG/26-27/0001, and AGGREGATOR_PAYOUT', () => {
    const db = setupDb();
    try {
      const { cashierId, masalaChaiId, water } = getIds(db);

      // Requires externalAggregatorId
      expect(() =>
        settleOrder(db, {
          channel: 'SWIGGY',
          staffId: cashierId,
          items: [{ menuItemId: masalaChaiId, qty: 2 }],
          now: bizNow,
        }),
      ).toThrow();

      const res = settleOrder(db, {
        channel: 'SWIGGY',
        externalAggregatorId: '4821',
        staffId: cashierId,
        items: [
          { menuItemId: masalaChaiId, qty: 2 }, // swiggy price = 6000 -> 12000
          { menuItemId: water.id, qty: 1 }, // swiggy price = 2400 -> 2400
        ],
        now: bizNow,
      });

      expect(res.order.channel).toBe('SWIGGY');
      expect(res.order.order_mode).toBe('AGGREGATOR');
      expect(res.order.gst_liability).toBe('AGGREGATOR_SEC_9_5');
      expect(res.order.cgst_paise).toBe(0);
      expect(res.order.sgst_paise).toBe(0);
      expect(res.order.external_aggregator_id).toBe('4821');
      expect(res.order.invoice_number).toBe('AGG/26-27/0001');
      expect(res.order.payments).toHaveLength(1);
      expect(res.order.payments![0].method).toBe('AGGREGATOR_PAYOUT');
      expect(res.order.payments![0].amount_paise).toBe(res.order.total_paise);
      expect(res.outboxItem).toBeNull();
      expect(res.kots).toHaveLength(1);

      // INV_26-27 must remain untouched
      expect(db.prepare(`SELECT last_value FROM counters WHERE counter_key = 'INV_26-27'`).get()).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('voidOrderWithCreditNote assigns CN/26-27/0001 and restores stock iff restoreStock = true', () => {
    const db = setupDb();
    try {
      const { cashierId, water, coke } = getIds(db);

      // Order 1: settle and void WITH stock restore
      const s1 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: water.id, qty: 3 }], // 3 * 3000 = 9000
        payments: [{ method: 'CASH', amountPaise: 9000 }],
        now: bizNow,
      });

      const waterQtyAfterS1 = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(water.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(waterQtyAfterS1).toBe(45);

      // Rejects Cashier PIN
      expect(() => voidOrderWithCreditNote(db, s1.order.id, 'Mistake', true, '0000', bizNow)).toThrow();

      const v1 = voidOrderWithCreditNote(db, s1.order.id, 'Duplicate bill', true, '1234', bizNow);
      expect(v1.order.status).toBe('VOIDED');
      expect(v1.creditNote.credit_note_number).toBe('CN/26-27/0001');
      expect(v1.creditNote.original_invoice_number).toBe('RC/26-27/0001');
      expect(v1.creditNote.restore_stock).toBe(true);

      const waterQtyAfterVoid = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(water.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(waterQtyAfterVoid).toBe(48);

      // Order 2: settle and void WITHOUT stock restore
      const s2 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: coke.id, qty: 2 }], // 2 * 5000 = 10000
        payments: [{ method: 'UPI', amountPaise: 10000 }],
        now: bizNow,
      });

      const v2 = voidOrderWithCreditNote(db, s2.order.id, 'Customer spilled drink', false, '1234', bizNow);
      expect(v2.creditNote.credit_note_number).toBe('CN/26-27/0002');
      expect(v2.creditNote.restore_stock).toBe(false);

      const cokeQtyAfterVoid = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coke.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(cokeQtyAfterVoid).toBe(34);
    } finally {
      db.close();
    }
  });

  it('voidOrderWithCreditNote assigns Credit Note business_date and FY from void timestamp on cross-FY voids', () => {
    const db = setupDb();
    try {
      const { cashierId, water } = getIds(db);
      const mar31 = new Date(2027, 2, 31, 14, 0, 0); // 2027-03-31 -> FY 26-27
      const apr01 = new Date(2027, 3, 1, 10, 0, 0); // 2027-04-01 10:00 -> FY 27-28

      const settled = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: water.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: 3000 }],
        now: mar31,
      });
      expect(settled.order.business_date).toBe('2027-03-31');
      expect(settled.order.fy_code).toBe('26-27');
      expect(settled.order.invoice_number).toBe('RC/26-27/0001');

      const voided = voidOrderWithCreditNote(db, settled.order.id, 'Cross-FY return', false, '1234', apr01);
      expect(voided.creditNote.business_date).toBe('2027-04-01');
      expect(voided.creditNote.fy_code).toBe('27-28');
      expect(voided.creditNote.credit_note_number).toBe('CN/27-28/0001');
      expect(voided.order.business_date).toBe('2027-03-31');
      expect(voided.order.fy_code).toBe('26-27');

      // Also verify default `now = new Date()` when `now` argument is omitted (as in IPC handler)
      const settled2 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: water.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: 3000 }],
        now: mar31,
      });
      vi.useFakeTimers();
      vi.setSystemTime(apr01);
      try {
        const voidedDefaultNow = voidOrderWithCreditNote(
          db,
          settled2.order.id,
          'Default now cross-FY return',
          false,
          '1234',
        );
        expect(voidedDefaultNow.creditNote.business_date).toBe('2027-04-01');
        expect(voidedDefaultNow.creditNote.fy_code).toBe('27-28');
        expect(voidedDefaultNow.creditNote.credit_note_number).toBe('CN/27-28/0002');
      } finally {
        vi.useRealTimers();
      }
    } finally {
      db.close();
    }
  });

  it('resetTestOrdersForLaunchDay clears orders/KOTs/payments/credit_notes/outbox/counters while preserving menu, settings, staff, and inventory current_qty', () => {
    const db = setupDb();
    try {
      const { ownerId, cashierId, water, masalaChaiId } = getIds(db);

      // Add a manual purchase movement (reference_order_id = null) that should be preserved
      db.prepare(
        `INSERT INTO stock_movements (inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id)
         VALUES (?, 'PURCHASE', 2, 1200, NULL, 'Opening top-up', ?)`,
      ).run(water.stock_item_id, ownerId);
      db.prepare(`UPDATE inventory_items SET current_qty = current_qty + 2 WHERE id = ?`).run(water.stock_item_id);

      const s1 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [
          { menuItemId: water.id, qty: 5 },
          { menuItemId: masalaChaiId, qty: 1 },
        ],
        payments: [{ method: 'CASH', amountPaise: 21000 }],
        customerPhone: '9876543210',
        now: bizNow,
      });
      voidOrderWithCreditNote(db, s1.order.id, 'Test void', false, '1234', bizNow);

      // Inventory should now be 48 + 2 - 5 = 45
      const qtyBeforeReset = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(water.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(qtyBeforeReset).toBe(45);

      // Rejects Cashier PIN
      expect(() => resetTestOrdersForLaunchDay(db, '0000')).toThrow();

      resetTestOrdersForLaunchDay(db, '1234');

      for (const table of [
        'credit_notes',
        'whatsapp_outbox',
        'payments',
        'kots',
        'order_item_addons',
        'order_items',
        'orders',
        'counters',
      ]) {
        const cnt = (db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number }).cnt;
        expect(cnt).toBe(0);
      }

      // Order-linked stock movements deleted; manual movement preserved
      const orderLinkedMovements = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM stock_movements WHERE reference_order_id IS NOT NULL`).get() as {
          cnt: number;
        }
      ).cnt;
      expect(orderLinkedMovements).toBe(0);
      const manualMovements = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM stock_movements WHERE reference_order_id IS NULL`).get() as {
          cnt: number;
        }
      ).cnt;
      expect(manualMovements).toBe(1);

      // Menu, settings, staff, and inventory current_qty preserved
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM menu_items`).get() as { cnt: number }).cnt).toBe(95);
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM settings`).get() as { cnt: number }).cnt).toBeGreaterThan(0);
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM staff_users`).get() as { cnt: number }).cnt).toBe(2);
      const qtyAfterReset = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(water.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(qtyAfterReset).toBe(45);
    } finally {
      db.close();
    }
  });

  it('deducts AUTO_SALE stock for variant.stock_item_id and addon.stock_item_id, and supports immediate COUNTER_PAY and ZOMATO', () => {
    const db = setupDb();
    try {
      const { cashierId, coldCoffeeId, coldCoffeeLargeId, extraEspressoId, masalaChaiId } = getIds(db);

      // Link AUTO_SALE inventory items to Large Cold Coffee variant and Extra Espresso Shot addon
      const invVariant = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Large Cup', 'pcs', 20, 500, 5, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };
      const invAddon = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Espresso Pod', 'pcs', 30, 1000, 5, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };

      db.prepare(`UPDATE menu_item_variants SET stock_item_id = ? WHERE id = ?`).run(invVariant.id, coldCoffeeLargeId);
      db.prepare(`UPDATE addons SET stock_item_id = ? WHERE id = ?`).run(invAddon.id, extraEspressoId);

      // Immediate COUNTER_PAY checkout: 2 Large Cold Coffee (takeaway 19000) + 2*Extra Espresso (3000) = 44000
      const counterPaid = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [
          {
            menuItemId: coldCoffeeId,
            variantId: coldCoffeeLargeId,
            qty: 2,
            addons: [{ addonId: extraEspressoId, qtyPerItem: 2 }],
          },
        ],
        payments: [{ method: 'CASH', amountPaise: 50000, cashTenderedPaise: 50000 }],
        now: bizNow,
      });

      expect(counterPaid.order.invoice_number).toBe('RC/26-27/0001');
      expect(counterPaid.order.daily_token).toBe(1);
      expect(counterPaid.order.total_paise).toBe(50000);
      expect(counterPaid.kots).toHaveLength(1);

      const cupAfter = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(invVariant.id) as { current_qty: number }
      ).current_qty;
      const podAfter = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(invAddon.id) as { current_qty: number }
      ).current_qty;
      expect(cupAfter).toBe(18); // 20 - 2
      expect(podAfter).toBe(26); // 30 - (2 * 2)

      // ZOMATO order increments AGG_26-27 independently
      const zomato = settleOrder(db, {
        channel: 'ZOMATO',
        externalAggregatorId: '9102',
        staffId: cashierId,
        items: [{ menuItemId: masalaChaiId, qty: 1 }],
        now: bizNow,
      });
      expect(zomato.order.gst_liability).toBe('AGGREGATOR_SEC_9_5');
      expect(zomato.order.invoice_number).toBe('AGG/26-27/0001');
      expect(zomato.order.external_aggregator_id).toBe('9102');
    } finally {
      db.close();
    }
  });

  it('rejects mismatched item/variant/addons on orderItemId, cross-channel transitions, and non-4-digit aggregator codes', () => {
    const db = setupDb();
    try {
      const { cashierId, coldCoffeeId, coldCoffeeLargeId, extraEspressoId, masalaChaiId } = getIds(db);

      const t1 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          {
            menuItemId: coldCoffeeId,
            variantId: coldCoffeeLargeId,
            qty: 1,
            addons: [{ addonId: extraEspressoId, qtyPerItem: 1 }],
          },
        ],
      });
      const existingLine = t1.items[0];

      // 1a. Rejects mismatched menuItemId for existing orderItemId
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [{ orderItemId: existingLine.id, menuItemId: masalaChaiId, qty: 1 }],
        }),
      ).toThrow('ORDER_ITEM_MISMATCH');

      // 1b. Rejects mismatched variantId for existing orderItemId
      const coldCoffeeRegular = db
        .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Regular'`)
        .get(coldCoffeeId) as { id: number };
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [
            {
              orderItemId: existingLine.id,
              menuItemId: coldCoffeeId,
              variantId: coldCoffeeRegular.id,
              qty: 1,
              addons: [{ addonId: extraEspressoId, qtyPerItem: 1 }],
            },
          ],
        }),
      ).toThrow('ORDER_ITEM_MISMATCH');

      // 1c. Rejects mismatched addons for existing orderItemId
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [
            {
              orderItemId: existingLine.id,
              menuItemId: coldCoffeeId,
              variantId: coldCoffeeLargeId,
              qty: 1,
              addons: [],
            },
          ],
        }),
      ).toThrow('ORDER_ITEM_MISMATCH');

      // 2a. moveOrMergeTable rejects non-DINE_IN source order
      const takeawayHold = saveOpenOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: masalaChaiId, qty: 1 }],
      });
      expect(() => moveOrMergeTable(db, takeawayHold.id, 'T6', cashierId)).toThrow('MOVE_TABLE_REQUIRES_DINE_IN');

      // 2b. settleOrder rejects cross-channel transition on existing open order
      expect(() =>
        settleOrder(db, {
          orderId: t1.id,
          channel: 'SWIGGY',
          externalAggregatorId: '4821',
          staffId: cashierId,
          now: bizNow,
        }),
      ).toThrow('CROSS_CHANNEL_SETTLEMENT_NOT_ALLOWED');

      // 2c. settleOrder rejects tableNumber on SWIGGY/ZOMATO
      expect(() =>
        settleOrder(db, {
          channel: 'SWIGGY',
          tableNumber: 'T7',
          externalAggregatorId: '4821',
          staffId: cashierId,
          items: [{ menuItemId: masalaChaiId, qty: 1 }],
          now: bizNow,
        }),
      ).toThrow('AGGREGATOR_CANNOT_HAVE_TABLE');

      // 3. Rejects non-4-digit externalAggregatorId values
      for (const badCode of ['123', '12345', '48ab', '   ']) {
        expect(() =>
          settleOrder(db, {
            channel: 'ZOMATO',
            externalAggregatorId: badCode,
            staffId: cashierId,
            items: [{ menuItemId: masalaChaiId, qty: 1 }],
            now: bizNow,
          }),
        ).toThrow('INVALID_AGGREGATOR_ID');
      }
    } finally {
      db.close();
    }
  });
});
