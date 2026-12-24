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

  // Attach AUTO_SALE test inventory items to Coffee and Vanilla for stock-deduction tests
  const invCoffee = db
    .prepare(
      `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
       VALUES ('Coffee Beans Pack', 'pcs', 48, 1200, 10, 'AUTO_SALE') RETURNING id`,
    )
    .get() as { id: number };
  db.prepare(`UPDATE menu_items SET stock_item_id = ? WHERE name = 'Coffee'`).run(invCoffee.id);

  const invVanilla = db
    .prepare(
      `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
       VALUES ('Vanilla Tub Pack', 'pcs', 36, 2200, 10, 'AUTO_SALE') RETURNING id`,
    )
    .get() as { id: number };
  db.prepare(`UPDATE menu_items SET stock_item_id = ? WHERE name = 'Vanilla'`).run(invVanilla.id);

  return db;
}

function getIds(db: ReturnType<typeof setupDb>) {
  const owner = db.prepare(`SELECT id FROM staff_users WHERE role = 'OWNER'`).get() as { id: number };
  const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
  const coffee = db.prepare(`SELECT id, stock_item_id FROM menu_items WHERE name = 'Coffee'`).get() as {
    id: number;
    stock_item_id: number;
  };
  const vanilla = db.prepare(`SELECT id, stock_item_id FROM menu_items WHERE name = 'Vanilla'`).get() as {
    id: number;
    stock_item_id: number;
  };
  const clubSandwich = db.prepare(`SELECT id FROM menu_items WHERE name = 'Club Sandwich'`).get() as { id: number };
  const clubNonVeg = db
    .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Non-Veg'`)
    .get(clubSandwich.id) as { id: number };
  const extraCheese = db.prepare(`SELECT id FROM addons WHERE name = 'Extra Cheese'`).get() as { id: number };
  const tea = db.prepare(`SELECT id FROM menu_items WHERE name = 'Tea'`).get() as { id: number };

  return {
    ownerId: owner.id,
    cashierId: cashier.id,
    coffee,
    vanilla,
    clubSandwichId: clubSandwich.id,
    clubNonVegId: clubNonVeg.id,
    extraCheeseId: extraCheese.id,
    teaId: tea.id,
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

      // Update cashier PIN requires valid owner PIN and strict 4-digit numeric format
      expect(() => updateStaffPin(db, cashierSession!.staffId, '5678', '0000')).toThrow();
      expect(() => updateStaffPin(db, cashierSession!.staffId, '123', '1234')).toThrow(
        'INVALID_PIN_FORMAT',
      );
      expect(() => updateStaffPin(db, cashierSession!.staffId, '12345', '1234')).toThrow(
        'INVALID_PIN_FORMAT',
      );
      expect(() => updateStaffPin(db, ownerUser!.id, '12345', '1234')).toThrow(
        'INVALID_PIN_FORMAT',
      );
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
      const { cashierId, clubSandwichId, clubNonVegId, extraCheeseId, teaId } = getIds(db);

      // Open T1 with Club Sandwich (Non-Veg) + Extra Cheese (qty 1)
      const t1Initial = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          {
            menuItemId: clubSandwichId,
            variantId: clubNonVegId,
            qty: 1,
            notes: 'Extra crispy',
            addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
          },
        ],
      });

      expect(t1Initial.status).toBe('OPEN');
      expect(t1Initial.table_number).toBe('T1');
      expect(t1Initial.daily_token).toBe(1);
      expect(t1Initial.business_date).toBe('2026-06-15');
      expect(t1Initial.fy_code).toBe('26-27');
      expect(t1Initial.items).toHaveLength(1);
      // Club Sandwich Non-Veg dine-in 13900 + Extra Cheese 2000 = 15900
      expect(t1Initial.items[0].base_unit_price_paise).toBe(13900);
      expect(t1Initial.items[0].addons_unit_total_paise).toBe(2000);
      expect(t1Initial.items[0].unit_price_paise).toBe(15900);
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
          items: [{ menuItemId: teaId, qty: 1 }],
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
          items: [{ menuItemId: teaId, qty: 1 }],
        }),
      ).toThrow();

      // Incremental KOT: increase Club Sandwich to qty 3 (+2) and add Tea (qty 2)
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
            menuItemId: clubSandwichId,
            variantId: clubNonVegId,
            qty: 3,
            notes: 'Extra crispy',
            addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
          },
          {
            menuItemId: teaId,
            qty: 2,
          },
        ],
      });

      expect(t1Updated.items).toHaveLength(2);
      const updatedSandwich = t1Updated.items.find((i) => i.menu_item_id === clubSandwichId)!;
      const updatedTea = t1Updated.items.find((i) => i.menu_item_id === teaId)!;
      expect(updatedSandwich.kot_printed_qty).toBe(3);
      expect(updatedTea.kot_printed_qty).toBe(2);

      const t1Kots = db.prepare(`SELECT * FROM kots WHERE order_id = ? ORDER BY id ASC`).all(t1Initial.id) as Array<{
        kot_number_daily: number;
        kot_type: string;
        items_json: string;
      }>;
      expect(t1Kots).toHaveLength(2);
      expect(t1Kots[0].kot_number_daily).toBe(1);
      expect(t1Kots[1].kot_number_daily).toBe(2);
      const secondKotItems = JSON.parse(t1Kots[1].items_json) as Array<{ qty: number; menuItemId: number }>;
      expect(secondKotItems.find((i) => i.menuItemId === clubSandwichId)?.qty).toBe(2);
      expect(secondKotItems.find((i) => i.menuItemId === teaId)?.qty).toBe(2);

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
              orderItemId: updatedSandwich.id,
              menuItemId: clubSandwichId,
              variantId: clubNonVegId,
              qty: 2,
              notes: 'Extra crispy',
              addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
            },
            {
              orderItemId: updatedTea.id,
              menuItemId: teaId,
              qty: 2,
            },
          ],
        }),
      ).toThrow();

      // Move T1 to free T4
      const movedToT4 = moveOrMergeTable(db, t1Initial.id, 'T4', cashierId);
      expect(movedToT4.table_number).toBe('T4');
      expect(movedToT4.items.find((i) => i.menu_item_id === clubSandwichId)?.kot_printed_qty).toBe(3);

      // Open T5 with Tea (qty 1) and merge T4 into T5
      const t5Order = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T5',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: teaId, qty: 1 }],
      });

      const mergedT5 = moveOrMergeTable(db, movedToT4.id, 'T5', cashierId);
      expect(mergedT5.id).toBe(t5Order.id);
      expect(mergedT5.table_number).toBe('T5');
      expect(db.prepare(`SELECT id FROM orders WHERE id = ?`).get(movedToT4.id)).toBeUndefined();

      const mergedSandwich = mergedT5.items.find((i) => i.menu_item_id === clubSandwichId)!;
      const mergedTea = mergedT5.items.find((i) => i.menu_item_id === teaId)!;
      expect(mergedSandwich.qty).toBe(3);
      expect(mergedSandwich.kot_printed_qty).toBe(3);
      expect(mergedTea.qty).toBe(3);
      expect(mergedTea.kot_printed_qty).toBe(3);

      const mergedKots = db.prepare(`SELECT id FROM kots WHERE order_id = ?`).all(mergedT5.id);
      expect(mergedKots).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it('supports TAKEAWAY hold-by-token and respects business_day_cutoff_hour', () => {
    const db = setupDb();
    try {
      const { cashierId, teaId } = getIds(db);

      // 02:30 AM on 2026-06-15 with cutoff hour 4 -> belongs to 2026-06-14
      const afterMidnightBeforeCutoff = new Date(2026, 5, 15, 2, 30, 0);
      const held = saveOpenOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        now: afterMidnightBeforeCutoff,
        items: [{ menuItemId: teaId, qty: 2 }],
      });

      expect(held.channel).toBe('TAKEAWAY');
      expect(held.order_mode).toBe('COUNTER_PAY');
      expect(held.table_number).toBeNull();
      expect(held.business_date).toBe('2026-06-14');
      expect(held.daily_token).toBe(1);
      // Tea takeaway price falls back to dine-in 1500 paise
      expect(held.items[0].unit_price_paise).toBe(1500);
      expect(held.subtotal_paise).toBe(3000);
    } finally {
      db.close();
    }
  });

  it('cancelKotItem rejects Cashier PIN, accepts Owner PIN, records CANCEL row in kots, and updates kot_printed_qty', () => {
    const db = setupDb();
    try {
      const { cashierId, teaId, clubSandwichId, clubNonVegId } = getIds(db);

      const openOrder = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T2',
        staffId: cashierId,
        now: bizNow,
        items: [
          { menuItemId: teaId, qty: 3 },
          { menuItemId: clubSandwichId, variantId: clubNonVegId, qty: 1 },
        ],
      });

      const teaLine = openOrder.items.find((i) => i.menu_item_id === teaId)!;
      const sandwichLine = openOrder.items.find((i) => i.menu_item_id === clubSandwichId)!;

      // Rejects Cashier PIN
      expect(() =>
        cancelKotItem(db, openOrder.id, teaLine.id, 1, 'Guest changed mind', '0000'),
      ).toThrow();

      // Rejects empty reason
      expect(() => cancelKotItem(db, openOrder.id, teaLine.id, 1, '   ', '1234')).toThrow();

      // Rejects newQty >= kot_printed_qty
      expect(() => cancelKotItem(db, openOrder.id, teaLine.id, 3, 'No change', '1234')).toThrow();

      // Partial cancel: 3 -> 1 (cancelled delta 2)
      const partialRes = cancelKotItem(db, openOrder.id, teaLine.id, 1, 'Kitchen delay', '1234');
      expect(partialRes.cancelKot.kot_type).toBe('CANCEL');
      expect(partialRes.cancelKot.cancel_reason).toBe('Kitchen delay');
      const partialCancelPayload = JSON.parse(partialRes.cancelKot.items_json) as Array<{ cancelledQty: number }>;
      expect(partialCancelPayload[0].cancelledQty).toBe(2);

      const updatedTea = partialRes.order.items.find((i) => i.id === teaLine.id)!;
      expect(updatedTea.qty).toBe(1);
      expect(updatedTea.kot_printed_qty).toBe(1);
      // Subtotal = 1*1500 + 1*13900 = 15400
      expect(partialRes.order.subtotal_paise).toBe(15400);

      // Full cancel of sandwichLine: 1 -> 0 removes row
      const fullRes = cancelKotItem(db, openOrder.id, sandwichLine.id, 0, 'Wrong item', '1234');
      expect(fullRes.order.items).toHaveLength(1);
      expect(fullRes.order.subtotal_paise).toBe(1500);
    } finally {
      db.close();
    }
  });

  it('guards against double-settlement, requires Owner PIN for discounts, splits payments, deducts AUTO_SALE stock, and enqueues WhatsApp outbox', () => {
    const db = setupDb();
    try {
      const { cashierId, coffee, vanilla, clubSandwichId, clubNonVegId } = getIds(db);

      const openOrder = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T3',
        staffId: cashierId,
        now: bizNow,
        items: [
          { menuItemId: coffee.id, qty: 2 }, // 2 * 2500 = 5000
          { menuItemId: vanilla.id, qty: 1 }, // 1 * 4900 = 4900
          { menuItemId: clubSandwichId, variantId: clubNonVegId, qty: 1 }, // 13900
        ],
      });

      // Subtotal = 23800; discount = 800 -> total = 23000
      // Rejects discount without Owner PIN
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          discountPaise: 800,
          payments: [{ method: 'CASH', amountPaise: 23000 }],
          now: bizNow,
        }),
      ).toThrow();

      // Rejects payment mismatch
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          discountPaise: 800,
          ownerPin: '1234',
          payments: [{ method: 'CASH', amountPaise: 20000 }],
          now: bizNow,
        }),
      ).toThrow();

      // Valid split CASH + UPI settlement with phone
      const settled = settleOrder(db, {
        orderId: openOrder.id,
        staffId: cashierId,
        discountPaise: 800,
        ownerPin: '1234',
        payments: [
          { method: 'CASH', amountPaise: 10000, cashTenderedPaise: 15000 },
          { method: 'UPI', amountPaise: 13000, reference: 'UPI-REF-99' },
        ],
        customerPhone: '9876543210',
        customerName: 'Aarav',
        now: bizNow,
      });

      expect(settled.order.status).toBe('SETTLED');
      expect(settled.order.gst_liability).toBe('RESTAURANT_5PCT');
      expect(settled.order.invoice_number).toBe('RC/26-27/0001');
      expect(settled.order.total_paise).toBe(23000);
      expect(settled.order.cgst_paise + settled.order.sgst_paise).toBeGreaterThan(0);
      expect(settled.order.payments).toHaveLength(2);
      expect(settled.order.customer?.phone_e164).toBe('+919876543210');
      expect(settled.outboxItem).not.toBeNull();
      expect(settled.outboxItem?.status).toBe('PENDING');
      expect(settled.outboxItem?.phone_e164).toBe('+919876543210');

      // Stock deducted for Coffee (48 -> 46) and Vanilla (36 -> 35)
      const coffeeInv = db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
        current_qty: number;
      };
      const vanillaInv = db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(vanilla.stock_item_id) as {
        current_qty: number;
      };
      expect(coffeeInv.current_qty).toBe(46);
      expect(vanillaInv.current_qty).toBe(35);

      // Double settlement guard
      expect(() =>
        settleOrder(db, {
          orderId: openOrder.id,
          staffId: cashierId,
          payments: [{ method: 'CASH', amountPaise: 23000 }],
          now: bizNow,
        }),
      ).toThrow('ORDER_ALREADY_SETTLED');

      // Confirm no duplicate invoice, payment, or stock movement was created
      const invCounter = db.prepare(`SELECT last_value FROM counters WHERE counter_key = 'INV_26-27'`).get() as {
        last_value: number;
      };
      expect(invCounter.last_value).toBe(1);
      const coffeeInvAfter = db
        .prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`)
        .get(coffee.stock_item_id) as { current_qty: number };
      expect(coffeeInvAfter.current_qty).toBe(46);
    } finally {
      db.close();
    }
  });

  it('handles SWIGGY aggregator settlement with AGGREGATOR_SEC_9_5, external_aggregator_id, AGG/26-27/0001, and AGGREGATOR_PAYOUT', () => {
    const db = setupDb();
    try {
      const { cashierId, teaId, coffee } = getIds(db);

      // Requires externalAggregatorId
      expect(() =>
        settleOrder(db, {
          channel: 'SWIGGY',
          staffId: cashierId,
          items: [{ menuItemId: teaId, qty: 2 }],
          now: bizNow,
        }),
      ).toThrow();

      const res = settleOrder(db, {
        channel: 'SWIGGY',
        externalAggregatorId: '4821',
        staffId: cashierId,
        items: [
          { menuItemId: teaId, qty: 2 }, // 3000
          { menuItemId: coffee.id, qty: 1 }, // 2500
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
      const { cashierId, coffee, vanilla } = getIds(db);

      // Order 1: settle and void WITH stock restore
      const s1 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: coffee.id, qty: 3 }], // 3 * 2500 = 7500
        payments: [{ method: 'CASH', amountPaise: 7500 }],
        now: bizNow,
      });

      const coffeeQtyAfterS1 = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(coffeeQtyAfterS1).toBe(45);

      // Rejects Cashier PIN
      expect(() => voidOrderWithCreditNote(db, s1.order.id, 'Mistake', true, '0000', bizNow)).toThrow();

      const v1 = voidOrderWithCreditNote(db, s1.order.id, 'Duplicate bill', true, '1234', bizNow);
      expect(v1.order.status).toBe('VOIDED');
      expect(v1.creditNote.credit_note_number).toBe('CN/26-27/0001');
      expect(v1.creditNote.original_invoice_number).toBe('RC/26-27/0001');
      expect(v1.creditNote.restore_stock).toBe(true);

      const coffeeQtyAfterVoid = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(coffeeQtyAfterVoid).toBe(48);

      // Order 2: settle and void WITHOUT stock restore
      const s2 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: vanilla.id, qty: 2 }], // 2 * 4900 = 9800
        payments: [{ method: 'UPI', amountPaise: 9800 }],
        now: bizNow,
      });

      const v2 = voidOrderWithCreditNote(db, s2.order.id, 'Customer spilled ice cream', false, '1234', bizNow);
      expect(v2.creditNote.credit_note_number).toBe('CN/26-27/0002');
      expect(v2.creditNote.restore_stock).toBe(false);

      const vanillaQtyAfterVoid = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(vanilla.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(vanillaQtyAfterVoid).toBe(34);
    } finally {
      db.close();
    }
  });

  it('voidOrderWithCreditNote assigns Credit Note business_date and FY from void timestamp on cross-FY voids', () => {
    const db = setupDb();
    try {
      const { cashierId, coffee } = getIds(db);
      const mar31 = new Date(2027, 2, 31, 14, 0, 0); // 2027-03-31 -> FY 26-27
      const apr01 = new Date(2027, 3, 1, 10, 0, 0); // 2027-04-01 10:00 -> FY 27-28

      const settled = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: coffee.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: 2500 }],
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
        items: [{ menuItemId: coffee.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: 2500 }],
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
      const { ownerId, cashierId, coffee, teaId } = getIds(db);

      // Add a manual purchase movement (reference_order_id = null) that should be preserved
      db.prepare(
        `INSERT INTO stock_movements (inventory_item_id, movement_type, qty_delta, unit_cost_paise, reference_order_id, note, staff_id)
         VALUES (?, 'PURCHASE', 2, 1200, NULL, 'Opening top-up', ?)`,
      ).run(coffee.stock_item_id, ownerId);
      db.prepare(`UPDATE inventory_items SET current_qty = current_qty + 2 WHERE id = ?`).run(coffee.stock_item_id);

      const s1 = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [
          { menuItemId: coffee.id, qty: 5 }, // 12500
          { menuItemId: teaId, qty: 1 }, // 1500
        ],
        payments: [{ method: 'CASH', amountPaise: 14000 }],
        customerPhone: '9876543210',
        now: bizNow,
      });
      voidOrderWithCreditNote(db, s1.order.id, 'Test void', false, '1234', bizNow);

      // Inventory should now be 48 + 2 - 5 = 45
      const qtyBeforeReset = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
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

      // Menu, settings, staff, and inventory current_qty preserved (94 regular + 26 Special ₹99 Offer)
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM menu_items`).get() as { cnt: number }).cnt).toBe(120);
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM settings`).get() as { cnt: number }).cnt).toBeGreaterThan(0);
      expect((db.prepare(`SELECT COUNT(*) AS cnt FROM staff_users`).get() as { cnt: number }).cnt).toBe(2);
      const qtyAfterReset = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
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
      const { cashierId, clubSandwichId, clubNonVegId, extraCheeseId, teaId } = getIds(db);

      // Link AUTO_SALE inventory items to Club Sandwich Non-Veg variant and Extra Cheese addon
      const invVariant = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Chicken Club Pack', 'pcs', 20, 500, 5, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };
      const invAddon = db
        .prepare(
          `INSERT INTO inventory_items (name, unit, current_qty, unit_cost_paise, low_stock_threshold, tracking_mode)
           VALUES ('Cheese Slice', 'pcs', 30, 1000, 5, 'AUTO_SALE') RETURNING id`,
        )
        .get() as { id: number };

      db.prepare(`UPDATE menu_item_variants SET stock_item_id = ? WHERE id = ?`).run(invVariant.id, clubNonVegId);
      db.prepare(`UPDATE addons SET stock_item_id = ? WHERE id = ?`).run(invAddon.id, extraCheeseId);

      // Immediate COUNTER_PAY checkout: 2 Club Sandwich Non-Veg (13900) + 2*Extra Cheese (2000) = 35800
      const counterPaid = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [
          {
            menuItemId: clubSandwichId,
            variantId: clubNonVegId,
            qty: 2,
            addons: [{ addonId: extraCheeseId, qtyPerItem: 2 }],
          },
        ],
        payments: [{ method: 'CASH', amountPaise: 35800, cashTenderedPaise: 40000 }],
        now: bizNow,
      });

      expect(counterPaid.order.invoice_number).toBe('RC/26-27/0001');
      expect(counterPaid.order.daily_token).toBe(1);
      expect(counterPaid.order.total_paise).toBe(35800);
      expect(counterPaid.kots).toHaveLength(1);

      const packAfter = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(invVariant.id) as { current_qty: number }
      ).current_qty;
      const sliceAfter = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(invAddon.id) as { current_qty: number }
      ).current_qty;
      expect(packAfter).toBe(18); // 20 - 2
      expect(sliceAfter).toBe(26); // 30 - (2 * 2)

      // ZOMATO order increments AGG_26-27 independently
      const zomato = settleOrder(db, {
        channel: 'ZOMATO',
        externalAggregatorId: '9102',
        staffId: cashierId,
        items: [{ menuItemId: teaId, qty: 1 }],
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
      const { cashierId, clubSandwichId, clubNonVegId, extraCheeseId, teaId } = getIds(db);

      const t1 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          {
            menuItemId: clubSandwichId,
            variantId: clubNonVegId,
            qty: 1,
            addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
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
          items: [{ orderItemId: existingLine.id, menuItemId: teaId, qty: 1 }],
        }),
      ).toThrow('ORDER_ITEM_MISMATCH');

      // 1b. Rejects mismatched variantId for existing orderItemId
      const clubVeg = db
        .prepare(`SELECT id FROM menu_item_variants WHERE menu_item_id = ? AND name = 'Veg'`)
        .get(clubSandwichId) as { id: number };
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
              menuItemId: clubSandwichId,
              variantId: clubVeg.id,
              qty: 1,
              addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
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
              menuItemId: clubSandwichId,
              variantId: clubNonVegId,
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
        items: [{ menuItemId: teaId, qty: 1 }],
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
          items: [{ menuItemId: teaId, qty: 1 }],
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
            items: [{ menuItemId: teaId, qty: 1 }],
            now: bizNow,
          }),
        ).toThrow('INVALID_AGGREGATOR_ID');
      }
    } finally {
      db.close();
    }
  });

  it('supports CARD payments, per-item discounts clamped <= total, skipKot takeaway hold, invalid phone/packaging checks, and CANCELLED status on last KOT cancel', () => {
    const db = setupDb();
    try {
      const { cashierId, coffee, teaId } = getIds(db);

      // Takeaway Hold with skipKot: true creates OPEN order without KOT
      const heldTakeaway = saveOpenOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        skipKot: true,
        now: bizNow,
        items: [{ menuItemId: teaId, qty: 2 }], // 3000
      });
      expect(heldTakeaway.status).toBe('OPEN');
      const kotsWhileHeld = db.prepare(`SELECT id FROM kots WHERE order_id = ?`).all(heldTakeaway.id);
      expect(kotsWhileHeld).toHaveLength(0);

      // Invalid phone & negative packaging rejected
      expect(() =>
        settleOrder(db, {
          orderId: heldTakeaway.id,
          staffId: cashierId,
          customerPhone: '12345',
          payments: [{ method: 'CARD', amountPaise: 3000 }],
          now: bizNow,
        }),
      ).toThrow('INVALID_CUSTOMER_PHONE');

      expect(() =>
        settleOrder(db, {
          orderId: heldTakeaway.id,
          staffId: cashierId,
          packagingPaise: -100,
          payments: [{ method: 'CARD', amountPaise: 3000 }],
          now: bizNow,
        }),
      ).toThrow('INVALID_PACKAGING');

      // Settle held Takeaway via CARD with per-item discount + order discount clamped <= subtotal
      const settledCard = settleOrder(db, {
        orderId: heldTakeaway.id,
        staffId: cashierId,
        items: [{ orderItemId: heldTakeaway.items[0].id, menuItemId: teaId, qty: 2, discountPaise: 1000 }],
        discountPaise: 5000, // 1000 + 5000 clamped to 3000
        ownerPin: '1234',
        payments: [], // totalPaise === 0 after full discount clamp
        now: bizNow,
      });
      expect(settledCard.order.status).toBe('SETTLED');
      expect(settledCard.order.discount_paise).toBe(3000);
      expect(settledCard.order.total_paise).toBe(0);
      expect(settledCard.order.items[0].discount_paise).toBe(1000);
      expect(settledCard.kots).toHaveLength(1);

      // CARD payment on normal order
      const cardOrder = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        items: [{ menuItemId: coffee.id, qty: 2 }], // 5000
        payments: [{ method: 'CARD', amountPaise: 5000, reference: 'POS-CARD-1' }],
        now: bizNow,
      });
      expect(cardOrder.order.payments![0].method).toBe('CARD');

      // Cancelling last KOT item transitions order to CANCELLED, clears table_number, sets settled_at, preserves kots
      const t8 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T8',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: teaId, qty: 1 }],
      });
      const cancelled = cancelKotItem(db, t8.id, t8.items[0].id, 0, 'Guest left', '1234');
      expect(cancelled.order.status).toBe('CANCELLED');
      expect(cancelled.order.table_number).toBeNull();
      expect(cancelled.order.settled_at).toBeTruthy();
      expect(cancelled.order.items).toHaveLength(0);
      const preservedKots = db.prepare(`SELECT kot_type FROM kots WHERE order_id = ? ORDER BY id ASC`).all(t8.id) as Array<{
        kot_type: string;
      }>;
      expect(preservedKots.map((k) => k.kot_type)).toEqual(['ORDER', 'CANCEL']);

      // Lowering an already Owner-approved discount without Owner PIN succeeds; raising requires Owner PIN
      const t9 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T9',
        staffId: cashierId,
        discountPaise: 1000,
        ownerPin: '1234',
        now: bizNow,
        items: [{ menuItemId: coffee.id, qty: 3 }], // 6000
      });
      expect(t9.discount_approved_by_staff_id).toBeTruthy();

      const lowered = saveOpenOrder(db, {
        orderId: t9.id,
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T9',
        staffId: cashierId,
        discountPaise: 500,
        now: bizNow,
        items: [{ orderItemId: t9.items[0].id, menuItemId: coffee.id, qty: 3 }],
      });
      expect(lowered.discount_paise).toBe(500);
      expect(lowered.discount_approved_by_staff_id).toBe(t9.discount_approved_by_staff_id);

      expect(() =>
        saveOpenOrder(db, {
          orderId: t9.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T9',
          staffId: cashierId,
          discountPaise: 1200,
          now: bizNow,
          items: [{ orderItemId: t9.items[0].id, menuItemId: coffee.id, qty: 3 }],
        }),
      ).toThrow('OWNER_PIN_REQUIRED_FOR_DISCOUNT');

      // cancelKotItem preserves unprinted (skipKot) units when cancelling KOT-printed units
      const t10 = saveOpenOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        skipKot: false,
        now: bizNow,
        items: [{ menuItemId: coffee.id, qty: 2 }], // kot_printed_qty = 2
      });
      const t10WithUnprinted = saveOpenOrder(db, {
        orderId: t10.id,
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        skipKot: true,
        now: bizNow,
        items: [{ orderItemId: t10.items[0].id, menuItemId: coffee.id, qty: 3 }], // qty=3, kot_printed_qty=2
      });
      expect(t10WithUnprinted.items[0].qty).toBe(3);
      expect(t10WithUnprinted.items[0].kot_printed_qty).toBe(2);

      const partialCancel = cancelKotItem(db, t10.id, t10.items[0].id, 1, '1 returned', '1234');
      expect(partialCancel.order.items[0].qty).toBe(2);
      expect(partialCancel.order.items[0].kot_printed_qty).toBe(1);

      const fullPrintedCancel = cancelKotItem(db, t10.id, t10.items[0].id, 0, 'Remaining printed returned', '1234');
      expect(fullPrintedCancel.order.status).toBe('OPEN');
      expect(fullPrintedCancel.order.items).toHaveLength(1);
      expect(fullPrintedCancel.order.items[0].qty).toBe(1);
      expect(fullPrintedCancel.order.items[0].kot_printed_qty).toBe(0);
    } finally {
      db.close();
    }
  });

  it('B2: allows existing open-table lines to hold/settle after item sold out or variant/addon deactivated, while blocking new/increased lines', () => {
    const db = setupDb();
    try {
      const { cashierId, coffee, clubSandwichId, clubNonVegId, extraCheeseId, teaId } = getIds(db);

      const t1 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          { menuItemId: coffee.id, qty: 1 },
          { menuItemId: clubSandwichId, variantId: clubNonVegId, qty: 1, addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }] },
        ],
      });

      const coffeeLine = t1.items.find((i) => i.menu_item_id === coffee.id)!;
      const clubLine = t1.items.find((i) => i.menu_item_id === clubSandwichId)!;

      // Mark coffee Sold Out, deactivate Non-Veg variant & Extra Cheese addon
      db.prepare(`UPDATE menu_items SET is_available = 0 WHERE id = ?`).run(coffee.id);
      db.prepare(`UPDATE menu_item_variants SET is_active = 0 WHERE id = ?`).run(clubNonVegId);
      db.prepare(`UPDATE addons SET is_active = 0 WHERE id = ?`).run(extraCheeseId);

      // Adding Tea to T1 while resending existing orderItemId lines must succeed
      const t1WithTea = saveOpenOrder(db, {
        orderId: t1.id,
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [
          { orderItemId: coffeeLine.id, menuItemId: coffee.id, qty: 1 },
          {
            orderItemId: clubLine.id,
            menuItemId: clubSandwichId,
            variantId: clubNonVegId,
            qty: 1,
            addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }],
          },
          { menuItemId: teaId, qty: 1 },
        ],
      });
      expect(t1WithTea.items).toHaveLength(3);

      // Increasing qty on the sold-out item must still fail
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [
            { orderItemId: coffeeLine.id, menuItemId: coffee.id, qty: 2 },
            { orderItemId: clubLine.id, menuItemId: clubSandwichId, variantId: clubNonVegId, qty: 1, addons: [{ addonId: extraCheeseId, qtyPerItem: 1 }] },
          ],
        }),
      ).toThrow('MENU_ITEM_UNAVAILABLE');

      // Adding a brand-new line of the deactivated variant must still fail
      expect(() =>
        saveOpenOrder(db, {
          orderId: t1.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T1',
          staffId: cashierId,
          now: bizNow,
          items: [
            { orderItemId: coffeeLine.id, menuItemId: coffee.id, qty: 1 },
            { menuItemId: clubSandwichId, variantId: clubNonVegId, qty: 1 },
          ],
        }),
      ).toThrow('VARIANT_UNAVAILABLE');

      // Settling T1 with edited items list must succeed
      const settled = settleOrder(db, {
        orderId: t1.id,
        staffId: cashierId,
        now: bizNow,
        items: t1WithTea.items.map((i) => ({
          orderItemId: i.id,
          menuItemId: i.menu_item_id,
          variantId: i.variant_id,
          qty: i.qty,
          addons: (i.addons ?? []).map((a) => ({ addonId: a.addon_id, qtyPerItem: a.qty_per_item })),
        })),
        payments: [{ method: 'CASH', amountPaise: t1WithTea.total_paise }],
      });
      expect(settled.order.status).toBe('SETTLED');
    } finally {
      db.close();
    }
  });

  it('m7: voidOrderWithCreditNote with restoreStock=true skips deactivated inventory items', () => {
    const db = setupDb();
    try {
      const { cashierId, coffee } = getIds(db);
      const settled = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: coffee.id, qty: 2 }],
        payments: [{ method: 'CASH', amountPaise: 5000 }],
      });
      const qtyAfterSale = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(qtyAfterSale).toBe(46);

      db.prepare(`UPDATE inventory_items SET is_active = 0 WHERE id = ?`).run(coffee.stock_item_id);
      voidOrderWithCreditNote(db, settled.order.id, 'Mistake', true, '1234', bizNow);

      const qtyAfterVoid = (
        db.prepare(`SELECT current_qty FROM inventory_items WHERE id = ?`).get(coffee.stock_item_id) as {
          current_qty: number;
        }
      ).current_qty;
      expect(qtyAfterVoid).toBe(46);
    } finally {
      db.close();
    }
  });

  it('C3: recomputes business_date and fy_code at settlement time for cross-FY open orders', () => {
    const db = setupDb();
    try {
      const { cashierId, teaId } = getIds(db);
      const t1 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: new Date(2027, 2, 31, 23, 30, 0),
        items: [{ menuItemId: teaId, qty: 1 }],
      });
      expect(t1.business_date).toBe('2027-03-31');
      expect(t1.fy_code).toBe('26-27');

      const settled = settleOrder(db, {
        orderId: t1.id,
        staffId: cashierId,
        now: new Date(2027, 3, 1, 5, 0, 0),
        payments: [{ method: 'CASH', amountPaise: t1.total_paise }],
      });
      expect(settled.order.business_date).toBe('2027-04-01');
      expect(settled.order.fy_code).toBe('27-28');
      expect(settled.order.invoice_number).toBe('RC/27-28/0001');
    } finally {
      db.close();
    }
  });

  it('C6: moveOrMergeTable keeps separate lines when unit_price_paise differs after a price change', () => {
    const db = setupDb();
    try {
      const { cashierId, teaId } = getIds(db);
      const t1 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T1',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: teaId, qty: 1 }],
      });
      const oldPrice = t1.items[0].unit_price_paise;
      const newPrice = oldPrice + 500;
      db.prepare(`UPDATE menu_items SET dine_in_price_paise = ? WHERE id = ?`).run(newPrice, teaId);

      const t2 = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T2',
        staffId: cashierId,
        now: bizNow,
        items: [{ menuItemId: teaId, qty: 1 }],
      });

      const merged = moveOrMergeTable(db, t1.id, 'T2', cashierId);
      expect(merged.id).toBe(t2.id);
      expect(merged.items).toHaveLength(2);
      expect(merged.items.map((i) => i.unit_price_paise).sort((a, b) => a - b)).toEqual([
        oldPrice,
        newPrice,
      ]);
      expect(merged.total_paise).toBe(
        Math.round((oldPrice + newPrice) / 100) * 100,
      );
    } finally {
      db.close();
    }
  });

  it('Bug #16: returns ORDER_VOIDED and ORDER_CANCELLED instead of ORDER_ALREADY_SETTLED', () => {
    const db = setupDb();
    try {
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const tea = db.prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE name = 'Tea'`).get() as {
        id: number;
        dine_in_price_paise: number;
      };
      const settled = settleOrder(db, {
        channel: 'TAKEAWAY',
        orderMode: 'COUNTER_PAY',
        staffId: cashier.id,
        now: new Date(2026, 5, 15, 12, 0, 0),
        items: [{ menuItemId: tea.id, qty: 1 }],
        payments: [{ method: 'CASH', amountPaise: tea.dine_in_price_paise }],
      });
      expect(() =>
        settleOrder(db, { orderId: settled.order.id, staffId: cashier.id, payments: [] }),
      ).toThrow('ORDER_ALREADY_SETTLED');

      voidOrderWithCreditNote(db, settled.order.id, 'Mistake', false, '1234');
      expect(() =>
        settleOrder(db, { orderId: settled.order.id, staffId: cashier.id, payments: [] }),
      ).toThrow('ORDER_VOIDED');

      const tab = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T6',
        staffId: cashier.id,
        now: new Date(2026, 5, 15, 12, 0, 0),
        items: [{ menuItemId: tea.id, qty: 1 }],
      });
      cancelKotItem(db, tab.id, tab.items[0].id, 0, 'Guest left', '1234');
      expect(() =>
        settleOrder(db, { orderId: tab.id, staffId: cashier.id, payments: [] }),
      ).toThrow('ORDER_CANCELLED');
    } finally {
      db.close();
    }
  });

  it('Bug #17: blocks shifting owner-approved discounts across lines or order-level without Owner PIN', () => {
    const db = setupDb();
    try {
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      const tea = db.prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE name = 'Tea'`).get() as {
        id: number;
        dine_in_price_paise: number;
      };
      const coffee = db
        .prepare(`SELECT id, dine_in_price_paise FROM menu_items WHERE name LIKE '%Coffee%' AND has_variants = 0 LIMIT 1`)
        .get() as { id: number; dine_in_price_paise: number };

      const tab = saveOpenOrder(db, {
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T7',
        staffId: cashier.id,
        ownerPin: '1234',
        now: new Date(2026, 5, 15, 12, 0, 0),
        items: [
          { menuItemId: tea.id, qty: 1, discountPaise: 500 },
          { menuItemId: coffee.id, qty: 1, discountPaise: 0 },
        ],
      });
      const teaLineId = tab.items.find((i) => i.menu_item_id === tea.id)!.id;
      const coffeeLineId = tab.items.find((i) => i.menu_item_id === coffee.id)!.id;

      // Shifting 500 paise from Tea -> Coffee without Owner PIN must fail in both saveOpenOrder and settleOrder
      expect(() =>
        saveOpenOrder(db, {
          orderId: tab.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T7',
          staffId: cashier.id,
          items: [
            { orderItemId: teaLineId, menuItemId: tea.id, qty: 1, discountPaise: 0 },
            { orderItemId: coffeeLineId, menuItemId: coffee.id, qty: 1, discountPaise: 500 },
          ],
        }),
      ).toThrow('OWNER_PIN_REQUIRED_FOR_DISCOUNT');

      expect(() =>
        settleOrder(db, {
          orderId: tab.id,
          staffId: cashier.id,
          items: [
            { orderItemId: teaLineId, menuItemId: tea.id, qty: 1, discountPaise: 0 },
            { orderItemId: coffeeLineId, menuItemId: coffee.id, qty: 1, discountPaise: 500 },
          ],
          payments: [{ method: 'CASH', amountPaise: tab.total_paise }],
        }),
      ).toThrow('OWNER_PIN_REQUIRED_FOR_DISCOUNT');

      // Shifting from line discount -> order-level discount without Owner PIN must fail
      expect(() =>
        saveOpenOrder(db, {
          orderId: tab.id,
          channel: 'DINE_IN',
          orderMode: 'TABLE_TAB',
          tableNumber: 'T7',
          staffId: cashier.id,
          discountPaise: 500,
          items: [
            { orderItemId: teaLineId, menuItemId: tea.id, qty: 1, discountPaise: 0 },
            { orderItemId: coffeeLineId, menuItemId: coffee.id, qty: 1, discountPaise: 0 },
          ],
        }),
      ).toThrow('OWNER_PIN_REQUIRED_FOR_DISCOUNT');

      // Legitimately reducing line A discount without Owner PIN succeeds
      const reduced = saveOpenOrder(db, {
        orderId: tab.id,
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T7',
        staffId: cashier.id,
        items: [
          { orderItemId: teaLineId, menuItemId: tea.id, qty: 1, discountPaise: 300 },
          { orderItemId: coffeeLineId, menuItemId: coffee.id, qty: 1, discountPaise: 0 },
        ],
      });
      expect(reduced.discount_paise).toBe(300);

      // Shifting WITH valid Owner PIN succeeds
      const approved = saveOpenOrder(db, {
        orderId: tab.id,
        channel: 'DINE_IN',
        orderMode: 'TABLE_TAB',
        tableNumber: 'T7',
        staffId: cashier.id,
        ownerPin: '1234',
        items: [
          { orderItemId: teaLineId, menuItemId: tea.id, qty: 1, discountPaise: 0 },
          { orderItemId: coffeeLineId, menuItemId: coffee.id, qty: 1, discountPaise: 500 },
        ],
      });
      expect(approved.discount_paise).toBe(500);
    } finally {
      db.close();
    }
  });
});
