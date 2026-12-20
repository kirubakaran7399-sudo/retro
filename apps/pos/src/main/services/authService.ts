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
const LOCKOUT_DURATIONS_MS = [30_000, 120_000, 600_000] as const;
const MAX_LOCKOUT_MS = LOCKOUT_DURATIONS_MS[LOCKOUT_DURATIONS_MS.length - 1];
const PIN_FORMAT_RE = /^\d{4}$/;

const KEY_FAILED_ATTEMPTS = 'auth_failed_attempts';
const KEY_OWNER_ONLY_LOCK = 'auth_owner_only_lock';
const KEY_OWNER_LOCK_FAILURES = 'auth_owner_lock_failures';
const KEY_LOCKOUT_STAGE = 'auth_lockout_stage';
const KEY_LOCKED_UNTIL_MS = 'auth_locked_until_ms';

const ALL_LOCK_KEYS = [
  KEY_FAILED_ATTEMPTS,
  KEY_OWNER_ONLY_LOCK,
  KEY_OWNER_LOCK_FAILURES,
  KEY_LOCKED_UNTIL_MS,
  KEY_LOCKOUT_STAGE,
] as const;

function isValidPinFormat(pin: unknown): pin is string {
  return typeof pin === 'string' && PIN_FORMAT_RE.test(pin);
}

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
  const tx = db.transaction(() => {
    const now = Date.now();
    let lockedUntilMs = readSettingInt(db, KEY_LOCKED_UNTIL_MS);
    if (lockedUntilMs > now) {
      if (lockedUntilMs - now > MAX_LOCKOUT_MS) {
        lockedUntilMs = now + MAX_LOCKOUT_MS;
        writeSettingValue(db, KEY_LOCKED_UNTIL_MS, String(lockedUntilMs));
      }
      return Math.max(1, Math.ceil((lockedUntilMs - now) / 1000));
    }
    if (lockedUntilMs > 0) {
      writeSettingValue(db, KEY_LOCKED_UNTIL_MS, '0');
      writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, '0');
      if (readSettingInt(db, KEY_OWNER_ONLY_LOCK) !== 1) {
        writeSettingValue(db, KEY_FAILED_ATTEMPTS, '0');
      }
    }
    return 0;
  });

  const remainingSeconds = tx.immediate();
  if (remainingSeconds > 0) {
    throw new Error(`PIN_RATE_LIMITED:${remainingSeconds}`);
  }
}

function clearAllLockState(db: Database.Database): void {
  const tx = db.transaction(() => {
    for (const key of ALL_LOCK_KEYS) {
      if (readSettingInt(db, key) !== 0) {
        writeSettingValue(db, key, '0');
      }
    }
  });
  tx.immediate();
}

function triggerEscalatingCooldown(db: Database.Database): void {
  const stage = Math.max(0, readSettingInt(db, KEY_LOCKOUT_STAGE));
  const durationMs = LOCKOUT_DURATIONS_MS[Math.min(stage, LOCKOUT_DURATIONS_MS.length - 1)];
  writeSettingValue(db, KEY_LOCKED_UNTIL_MS, String(Date.now() + durationMs));
  writeSettingValue(
    db,
    KEY_LOCKOUT_STAGE,
    String(Math.min(stage + 1, LOCKOUT_DURATIONS_MS.length - 1)),
  );
}

function recordLoginFailure(db: Database.Database): void {
  const tx = db.transaction(() => {
    const ownerOnlyLock = readSettingInt(db, KEY_OWNER_ONLY_LOCK) === 1;
    if (ownerOnlyLock) {
      const ownerLockFailures = readSettingInt(db, KEY_OWNER_LOCK_FAILURES) + 1;
      if (ownerLockFailures >= MAX_PIN_FAILURES) {
        writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, '0');
        triggerEscalatingCooldown(db);
      } else {
        writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, String(ownerLockFailures));
      }
      return;
    }

    const attempts = readSettingInt(db, KEY_FAILED_ATTEMPTS) + 1;
    writeSettingValue(db, KEY_FAILED_ATTEMPTS, String(attempts));
    if (attempts >= MAX_PIN_FAILURES) {
      writeSettingValue(db, KEY_OWNER_ONLY_LOCK, '1');
      writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, '0');
      triggerEscalatingCooldown(db);
    }
  });
  tx.immediate();
}

function recordOwnerFailure(db: Database.Database): void {
  const tx = db.transaction(() => {
    const ownerOnlyLock = readSettingInt(db, KEY_OWNER_ONLY_LOCK) === 1;
    if (ownerOnlyLock) {
      const ownerLockFailures = readSettingInt(db, KEY_OWNER_LOCK_FAILURES) + 1;
      if (ownerLockFailures >= MAX_PIN_FAILURES) {
        writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, '0');
        triggerEscalatingCooldown(db);
      } else {
        writeSettingValue(db, KEY_OWNER_LOCK_FAILURES, String(ownerLockFailures));
      }
      return;
    }

    const attempts = readSettingInt(db, KEY_FAILED_ATTEMPTS) + 1;
    writeSettingValue(db, KEY_FAILED_ATTEMPTS, String(attempts));
    if (attempts >= MAX_PIN_FAILURES) {
      triggerEscalatingCooldown(db);
    }
  });
  tx.immediate();
}

/**
 * Verifies a plaintext staff PIN against active staff accounts.
 * Returns a sanitized StaffSession or null if no active account matches.
 */
export function verifyPin(db: Database.Database, pin: string): StaffSession | null {
  assertPinNotRateLimited(db);
  if (!isValidPinFormat(pin)) {
    throw new Error('INVALID_PIN_FORMAT');
  }

  const ownerOnlyLock = readSettingInt(db, KEY_OWNER_ONLY_LOCK) === 1;
  const rows = db
    .prepare(`SELECT id, name, role, pin_hash FROM staff_users WHERE is_active = 1 ORDER BY id ASC`)
    .all() as Array<Pick<StaffRow, 'id' | 'name' | 'role' | 'pin_hash'>>;

  for (const row of rows) {
    if (verifyPinHash(pin, row.pin_hash)) {
      if (ownerOnlyLock && row.role !== 'OWNER') {
        throw new Error('OWNER_PIN_REQUIRED');
      }
      clearAllLockState(db);
      return {
        staffId: row.id,
        name: row.name,
        role: row.role,
      };
    }
  }

  recordLoginFailure(db);
  return null;
}

/**
 * Verifies an Owner PIN against active OWNER accounts.
 * Returns a sanitized StaffUser (without pin_hash) or null.
 */
export function verifyOwnerPin(db: Database.Database, pin: string): StaffUser | null {
  assertPinNotRateLimited(db);
  if (!isValidPinFormat(pin)) {
    throw new Error('INVALID_PIN_FORMAT');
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
      clearAllLockState(db);
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        is_active: row.is_active === 1,
        created_at: row.created_at,
      };
    }
  }

  recordOwnerFailure(db);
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
    if (!isValidPinFormat(newPin)) {
      throw new Error('INVALID_PIN_FORMAT');
    }

    const target = db
      .prepare(`SELECT id FROM staff_users WHERE id = ? AND is_active = 1`)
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
