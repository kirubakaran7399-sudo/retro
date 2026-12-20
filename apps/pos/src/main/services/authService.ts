import type Database from 'better-sqlite3';
import type { StaffRole, StaffSession, StaffUser } from '@retro/shared';
import { hashPin, verifyPinHash } from '../db/pinCrypto';

interface StaffRow {
  id: number;
  name: string;
  role: StaffRole;
  pin_hash: string;
  is_active: number;
  created_at: string;
}

const MAX_PIN_FAILURES = 8;
const PIN_LOCKOUT_MS = 30_000;

function readSettingInt(db: Database.Database, key: string): number {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  const parsed = Number(row?.value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function writeSettingValue(db: Database.Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

function assertPinNotRateLimited(db: Database.Database): void {
  const lockedUntilMs = readSettingInt(db, 'auth_locked_until_ms');
  if (lockedUntilMs > Date.now()) {
    throw new Error('PIN_RATE_LIMITED');
  }
  if (lockedUntilMs > 0) {
    writeSettingValue(db, 'auth_failed_attempts', '0');
    writeSettingValue(db, 'auth_locked_until_ms', '0');
  }
}

function recordPinSuccess(db: Database.Database): void {
  if (readSettingInt(db, 'auth_failed_attempts') > 0 || readSettingInt(db, 'auth_locked_until_ms') > 0) {
    writeSettingValue(db, 'auth_failed_attempts', '0');
    writeSettingValue(db, 'auth_locked_until_ms', '0');
  }
}

function recordPinFailure(db: Database.Database): void {
  const attempts = readSettingInt(db, 'auth_failed_attempts') + 1;
  writeSettingValue(db, 'auth_failed_attempts', String(attempts));
  if (attempts >= MAX_PIN_FAILURES) {
    writeSettingValue(db, 'auth_locked_until_ms', String(Date.now() + PIN_LOCKOUT_MS));
  }
}

/**
 * Verifies a plaintext staff PIN against active staff accounts.
 * Returns a sanitized StaffSession or null if no active account matches.
 */
export function verifyPin(db: Database.Database, pin: string): StaffSession | null {
  assertPinNotRateLimited(db);
  if (!pin) {
    recordPinFailure(db);
    return null;
  }

  const rows = db
    .prepare(`SELECT id, name, role, pin_hash FROM staff_users WHERE is_active = 1 ORDER BY id ASC`)
    .all() as Array<Pick<StaffRow, 'id' | 'name' | 'role' | 'pin_hash'>>;

  for (const row of rows) {
    if (verifyPinHash(pin, row.pin_hash)) {
      recordPinSuccess(db);
      return {
        staffId: row.id,
        name: row.name,
        role: row.role,
      };
    }
  }

  recordPinFailure(db);
  return null;
}

/**
 * Verifies an Owner PIN against active OWNER accounts.
 * Returns a sanitized StaffUser (without pin_hash) or null.
 */
export function verifyOwnerPin(db: Database.Database, pin: string): StaffUser | null {
  assertPinNotRateLimited(db);
  if (!pin) {
    recordPinFailure(db);
    return null;
  }

  const rows = db
    .prepare(
      `SELECT id, name, role, pin_hash, is_active, created_at
       FROM staff_users
       WHERE role = 'OWNER' AND is_active = 1
       ORDER BY id ASC`,
    )
    .all() as StaffRow[];

  for (const row of rows) {
    if (verifyPinHash(pin, row.pin_hash)) {
      recordPinSuccess(db);
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        is_active: row.is_active === 1,
        created_at: row.created_at,
      };
    }
  }

  recordPinFailure(db);
  return null;
}

/**
 * Updates a staff user's PIN after verifying an active Owner PIN.
 */
export function updateStaffPin(
  db: Database.Database,
  targetStaffId: number,
  newPin: string,
  ownerPin: string,
): void {
  // Verify BEFORE the transaction: a failed PIN throws, and a rollback would erase the lockout counter.
  if (!verifyOwnerPin(db, ownerPin)) {
    throw new Error('INVALID_OWNER_PIN');
  }
  const tx = db.transaction(() => {
    if (!/^\d{4}$/.test(newPin)) {
      throw new Error('INVALID_PIN_FORMAT');
    }

    const target = db
      .prepare(`SELECT id FROM staff_users WHERE id = ?`)
      .get(targetStaffId) as { id: number } | undefined;
    if (!target) {
      throw new Error('STAFF_NOT_FOUND');
    }

    const otherActive = db
      .prepare(`SELECT id, pin_hash FROM staff_users WHERE is_active = 1 AND id != ?`)
      .all(targetStaffId) as Array<{ id: number; pin_hash: string }>;

    for (const row of otherActive) {
      if (verifyPinHash(newPin, row.pin_hash)) {
        throw new Error('PIN_ALREADY_IN_USE');
      }
    }

    db.prepare(`UPDATE staff_users SET pin_hash = ? WHERE id = ?`).run(hashPin(newPin), targetStaffId);
  });

  tx.immediate();
}
