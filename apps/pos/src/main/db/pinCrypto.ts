import crypto from 'node:crypto';

const HASH_PREFIX = 'scrypt';
const SALT_BYTES = 16;
const KEY_LENGTH = 64;

/**
 * Hashes a staff PIN with a random 16-byte salt using scrypt.
 */
export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = crypto.scryptSync(pin, salt, KEY_LENGTH).toString('hex');
  return `${HASH_PREFIX}:${salt}:${derived}`;
}

/**
 * Verifies a plaintext PIN against a stored scrypt hash in constant time.
 */
export function verifyPinHash(pin: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== HASH_PREFIX) {
    return false;
  }

  const [, salt, storedHex] = parts;
  if (!salt || !storedHex) {
    return false;
  }

  const storedBuf = Buffer.from(storedHex, 'hex');
  if (storedBuf.length !== KEY_LENGTH) {
    return false;
  }

  const computedBuf = crypto.scryptSync(pin, salt, KEY_LENGTH);
  return crypto.timingSafeEqual(computedBuf, storedBuf);
}
