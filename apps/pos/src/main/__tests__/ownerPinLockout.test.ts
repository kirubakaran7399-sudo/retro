import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { updateStaffPin, verifyOwnerPin } from '../services/authService';
import { recordStockMovement, upsertInventoryItem } from '../services/inventoryService';
import { cancelKotItem, resetTestOrdersForLaunchDay, saveOpenOrder, settleOrder, voidOrderWithCreditNote } from '../services/orderService';
import {
  updateRestaurantSettings,
  upsertAddon,
  upsertCategory,
  upsertMenuItem,
  upsertMenuItemVariant,
} from '../services/posQueryService';

const tempDirs: string[] = [];

function setupDb(): Database.Database {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-pos-lockout-'));
  tempDirs.push(dir);
  const db = openDatabase(path.join(dir, 'pos.sqlite'));
  seedDefaultsIfEmpty(db);
  return db;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const OWNER_GATED: Record<string, (db: Database.Database, pin: string) => unknown> = {
  updateStaffPin: (db, pin) => updateStaffPin(db, 1, '5555', pin),
  recordStockMovement: (db, pin) =>
    recordStockMovement(db, { inventoryItemId: 1, movementType: 'PURCHASE', qty: 1, ownerPin: pin } as never),
  upsertInventoryItem: (db, pin) =>
    upsertInventoryItem(db, { name: 'X', unit: 'kg', unitCostPaise: 1, lowStockThreshold: 1, ownerPin: pin } as never),
  cancelKotItem: (db, pin) => cancelKotItem(db, 1, 1, 0, 'oops', pin),
  voidOrderWithCreditNote: (db, pin) => voidOrderWithCreditNote(db, 1, 'oops', false, pin),
  resetTestOrdersForLaunchDay: (db, pin) => resetTestOrdersForLaunchDay(db, pin),
  updateRestaurantSettings: (db, pin) => updateRestaurantSettings(db, { restaurant_name: 'X' }, pin),
  upsertCategory: (db, pin) => upsertCategory(db, { name: 'Zed', ownerPin: pin }),
  upsertMenuItem: (db, pin) => upsertMenuItem(db, { ownerPin: pin } as never),
  upsertMenuItemVariant: (db, pin) => upsertMenuItemVariant(db, { ownerPin: pin } as never),
  upsertAddon: (db, pin) => upsertAddon(db, { ownerPin: pin } as never),
  'discount approval (saveOpenOrder)': (db, pin) => discountSave(db, pin),
  'discount approval (settleOrder)': (db, pin) => discountSettle(db, pin),
};

function firstItemAndStaff(db: Database.Database) {
  const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
  const item = db
    .prepare(`SELECT id FROM menu_items WHERE has_variants = 0 AND is_available = 1 LIMIT 1`)
    .get() as { id: number };
  return { staffId: cashier.id, menuItemId: item.id };
}

function discountSave(db: Database.Database, pin: string) {
  const { staffId, menuItemId } = firstItemAndStaff(db);
  return saveOpenOrder(db, {
    channel: 'DINE_IN',
    orderMode: 'TABLE_TAB',
    tableNumber: 'T1',
    staffId,
    discountPaise: 100,
    ownerPin: pin,
    items: [{ menuItemId, qty: 1 }],
  } as never);
}

function discountSettle(db: Database.Database, pin: string) {
  const { staffId, menuItemId } = firstItemAndStaff(db);
  return settleOrder(db, {
    channel: 'TAKEAWAY',
    orderMode: 'COUNTER_PAY',
    staffId,
    discountPaise: 100,
    ownerPin: pin,
    items: [{ menuItemId, qty: 1 }],
    payments: [{ method: 'CASH', amountPaise: 100000 }],
  } as never);
}

describe('B1: Owner PIN lockout survives owner-gated mutations', () => {
  for (const [name, call] of Object.entries(OWNER_GATED)) {
    it(`${name}: 8 wrong PINs persist the failure counter and lock out even the right PIN`, () => {
      const db = setupDb();
      try {
        for (let i = 0; i < 8; i += 1) {
          expect(() => call(db, '9999')).toThrow('INVALID_OWNER_PIN');
        }
        const attempts = db.prepare(`SELECT value FROM settings WHERE key = 'auth_failed_attempts'`).get() as {
          value: string;
        };
        expect(Number(attempts.value)).toBe(8);
        expect(() => verifyOwnerPin(db, '1234')).toThrow('PIN_RATE_LIMITED');
        expect(() => call(db, '1234')).toThrow('PIN_RATE_LIMITED');
      } finally {
        db.close();
      }
    });
  }

  it('C7: resets auth_failed_attempts after the lockout cooldown expires so 1 typo does not re-lock immediately', () => {
    const db = setupDb();
    try {
      for (let i = 0; i < 8; i += 1) {
        expect(verifyOwnerPin(db, '9999')).toBeNull();
      }
      expect(() => verifyOwnerPin(db, '1234')).toThrow('PIN_RATE_LIMITED');

      // Simulate cooldown expiry
      db.prepare(`UPDATE settings SET value = ? WHERE key = 'auth_locked_until_ms'`).run(
        String(Date.now() - 1000),
      );

      // A single typo after cooldown should reset count and record 1 failure, not immediately re-lock
      expect(verifyOwnerPin(db, '9999')).toBeNull();
      const attempts = db.prepare(`SELECT value FROM settings WHERE key = 'auth_failed_attempts'`).get() as {
        value: string;
      };
      const lockedUntil = db.prepare(`SELECT value FROM settings WHERE key = 'auth_locked_until_ms'`).get() as {
        value: string;
      };
      expect(Number(attempts.value)).toBe(1);
      expect(Number(lockedUntil.value)).toBe(0);
    } finally {
      db.close();
    }
  });
});
