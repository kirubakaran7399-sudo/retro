import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { updateStaffPin, verifyOwnerPin, verifyPin } from '../services/authService';
import { recordStockMovement, upsertInventoryItem } from '../services/inventoryService';
import { cancelKotItem, resetTestOrdersForLaunchDay, saveOpenOrder, settleOrder, voidOrderWithCreditNote } from '../services/orderService';
import {
  toggleMenuItemAvailability,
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

function readSettingValue(db: Database.Database, key: string): string | undefined {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

describe('PIN format validation & Owner-only login recovery lock', () => {
  it('rejects malformed and non-string PINs with INVALID_PIN_FORMAT in verifyPin and verifyOwnerPin', () => {
    const db = setupDb();
    try {
      const invalidInputs: unknown[] = ['12345', ' 1234', 'abcd', '١٢٣٤', 1234, {}];
      for (const bad of invalidInputs) {
        expect(() => verifyPin(db, bad as string)).toThrow('INVALID_PIN_FORMAT');
        expect(() => verifyOwnerPin(db, bad as string)).toThrow('INVALID_PIN_FORMAT');
      }
      expect(Number(readSettingValue(db, 'auth_failed_attempts') ?? 0)).toBe(0);
      expect(Number(readSettingValue(db, 'auth_owner_only_lock') ?? 0)).toBe(0);
    } finally {
      db.close();
    }
  });

  it('updateStaffPin rejects non-string newPin with INVALID_PIN_FORMAT and inactive target with STAFF_NOT_FOUND', () => {
    const db = setupDb();
    try {
      const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as { id: number };
      expect(() => updateStaffPin(db, cashier.id, 1234 as unknown as string, '1234')).toThrow(
        'INVALID_PIN_FORMAT',
      );

      db.prepare(`UPDATE staff_users SET is_active = 0 WHERE id = ?`).run(cashier.id);
      expect(() => updateStaffPin(db, cashier.id, '5678', '1234')).toThrow('STAFF_NOT_FOUND');
    } finally {
      db.close();
    }
  });

  it('enters owner-only lock after 8 wrong login tries, blocks cashier with OWNER_PIN_REQUIRED, and unlocks on owner PIN', () => {
    const db = setupDb();
    try {
      for (let i = 0; i < 8; i += 1) {
        expect(verifyPin(db, '9999')).toBeNull();
      }
      expect(readSettingValue(db, 'auth_owner_only_lock')).toBe('1');
      expect(Number(readSettingValue(db, 'auth_locked_until_ms') ?? '0')).toBeGreaterThan(Date.now());
      expect(readSettingValue(db, 'auth_lockout_stage')).toBe('1');

      // Cooldown blocks attempts immediately after the 8th wrong guess
      expect(() => verifyPin(db, '1234')).toThrow(/^PIN_RATE_LIMITED:\d+$/);

      // After cooldown expires, owner-only lock remains active and blocks cashier
      db.prepare(`UPDATE settings SET value = ? WHERE key = 'auth_locked_until_ms'`).run(
        String(Date.now() - 1000),
      );
      expect(() => verifyPin(db, '0000')).toThrow('OWNER_PIN_REQUIRED');
      expect(readSettingValue(db, 'auth_owner_only_lock')).toBe('1');

      // Real Owner PIN unlocks immediately and clears all lock keys
      const ownerSession = verifyPin(db, '1234');
      expect(ownerSession).toMatchObject({ role: 'OWNER' });
      expect(readSettingValue(db, 'auth_owner_only_lock') ?? '0').toBe('0');
      expect(readSettingValue(db, 'auth_failed_attempts') ?? '0').toBe('0');
      expect(readSettingValue(db, 'auth_owner_lock_failures') ?? '0').toBe('0');
      expect(readSettingValue(db, 'auth_locked_until_ms') ?? '0').toBe('0');
      expect(readSettingValue(db, 'auth_lockout_stage') ?? '0').toBe('0');

      // Cashier login works again after owner unlock
      expect(verifyPin(db, '0000')).toMatchObject({ role: 'CASHIER' });
    } finally {
      db.close();
    }
  });

  it('escalates cooldown (30s then 2m) on repeated batches of 8 wrong tries while in owner-only lock', () => {
    const db = setupDb();
    try {
      // Trigger owner-only lock + immediate 30s cooldown (stage 0 -> 1)
      for (let i = 0; i < 8; i += 1) {
        expect(verifyPin(db, '9999')).toBeNull();
      }
      expect(readSettingValue(db, 'auth_owner_only_lock')).toBe('1');
      let caught = '';
      try {
        verifyPin(db, '1234');
      } catch (err) {
        caught = (err as Error).message;
      }
      const firstMatch = /^PIN_RATE_LIMITED:(\d+)$/.exec(caught);
      expect(firstMatch).not.toBeNull();
      expect(Number(firstMatch![1])).toBeGreaterThan(0);
      expect(Number(firstMatch![1])).toBeLessThanOrEqual(30);
      expect(readSettingValue(db, 'auth_lockout_stage')).toBe('1');
      expect(readSettingValue(db, 'auth_owner_lock_failures')).toBe('0');

      // Expire 30s cooldown; owner-only lock remains active
      db.prepare(`UPDATE settings SET value = ? WHERE key = 'auth_locked_until_ms'`).run(
        String(Date.now() - 1000),
      );
      expect(() => verifyPin(db, '0000')).toThrow('OWNER_PIN_REQUIRED');

      // 8 more wrong tries -> 2m (120s) cooldown (stage 1 -> 2)
      for (let i = 0; i < 8; i += 1) {
        expect(verifyPin(db, '7777')).toBeNull();
      }
      caught = '';
      try {
        verifyPin(db, '1234');
      } catch (err) {
        caught = (err as Error).message;
      }
      const secondMatch = /^PIN_RATE_LIMITED:(\d+)$/.exec(caught);
      expect(secondMatch).not.toBeNull();
      expect(Number(secondMatch![1])).toBeGreaterThan(30);
      expect(Number(secondMatch![1])).toBeLessThanOrEqual(120);
      expect(readSettingValue(db, 'auth_lockout_stage')).toBe('2');
    } finally {
      db.close();
    }
  });

  it('clamps lockedUntilMs when the system clock jumps backward', () => {
    const db = setupDb();
    try {
      const now = Date.now();
      const farFuture = now + 24 * 60 * 60 * 1000;
      db.prepare(
        `INSERT INTO settings (key, value) VALUES ('auth_locked_until_ms', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(farFuture));

      let caught = '';
      try {
        verifyPin(db, '1234');
      } catch (err) {
        caught = (err as Error).message;
      }
      const match = /^PIN_RATE_LIMITED:(\d+)$/.exec(caught);
      expect(match).not.toBeNull();
      expect(Number(match![1])).toBeLessThanOrEqual(600);

      const stored = Number(readSettingValue(db, 'auth_locked_until_ms'));
      expect(stored - Date.now()).toBeLessThanOrEqual(600_000);
    } finally {
      db.close();
    }
  });

  it('toggleMenuItemAvailability does not fall through to staffId when a wrong non-empty ownerPin is supplied', () => {
    const db = setupDb();
    try {
      const { staffId, menuItemId } = firstItemAndStaff(db);
      expect(() =>
        toggleMenuItemAvailability(db, menuItemId, false, { staffId, ownerPin: '9999' }),
      ).toThrow('INVALID_OWNER_PIN');
    } finally {
      db.close();
    }
  });
});
