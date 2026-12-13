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

/**
 * Verifies a plaintext staff PIN against active staff accounts.
 * Returns a sanitized StaffSession or null if no active account matches.
 */
export function verifyPin(db: Database.Database, pin: string): StaffSession | null {
  if (!pin) {
    return null;
  }

  const rows = db
    .prepare(`SELECT id, name, role, pin_hash FROM staff_users WHERE is_active = 1 ORDER BY id ASC`)
    .all() as Array<Pick<StaffRow, 'id' | 'name' | 'role' | 'pin_hash'>>;

  for (const row of rows) {
    if (verifyPinHash(pin, row.pin_hash)) {
      return {
        staffId: row.id,
        name: row.name,
        role: row.role,
      };
    }
  }

  return null;
}

/**
 * Verifies an Owner PIN against active OWNER accounts.
 * Returns a sanitized StaffUser (without pin_hash) or null.
 */
export function verifyOwnerPin(db: Database.Database, pin: string): StaffUser | null {
  if (!pin) {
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
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        is_active: row.is_active === 1,
        created_at: row.created_at,
      };
    }
  }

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
  const tx = db.transaction(() => {
    const owner = verifyOwnerPin(db, ownerPin);
    if (!owner) {
      throw new Error('INVALID_OWNER_PIN');
    }

    if (!/^\d{4,8}$/.test(newPin)) {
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

  tx();
}
