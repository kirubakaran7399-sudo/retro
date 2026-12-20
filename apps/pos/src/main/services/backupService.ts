import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

const BACKUP_FILE_PATTERN = /^retro-pos-.*\.sqlite$/;
const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

async function retryOnTransientLock<T>(
  fn: () => T,
  maxRetries = 4,
  baseDelayMs = 50,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fn();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt < maxRetries && code && TRANSIENT_LOCK_CODES.has(code)) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
        continue;
      }
      throw err;
    }
  }
}

/**
 * Checks whether a non-empty backup snapshot exists for the given local calendar date.
 */
export function hasBackupForToday(backupDir: string, date = new Date()): boolean {
  const trimmed = backupDir.trim();
  if (!trimmed || !fs.existsSync(trimmed)) {
    return false;
  }
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const prefix = `retro-pos-${yyyy}${mm}${dd}-`;
  try {
    return fs.readdirSync(trimmed).some((name) => {
      if (!name.startsWith(prefix) || !name.endsWith('.sqlite')) {
        return false;
      }
      try {
        const stat = fs.statSync(path.join(trimmed, name));
        return stat.isFile() && stat.size > 0;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

function formatBackupTimestamp(date: Date): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${yyyy}${mm}${dd}-${hh}${min}${ss}-${ms}`;
}

function buildUniqueBackupPath(resolvedDir: string): string {
  let candidateMs = Date.now();
  while (true) {
    const filename = `retro-pos-${formatBackupTimestamp(new Date(candidateMs))}.sqlite`;
    const targetPath = path.join(resolvedDir, filename);
    if (!fs.existsSync(targetPath)) {
      return targetPath;
    }
    candidateMs += 1;
  }
}

/**
 * Executes an online SQLite `.backup()` snapshot into `backupDir` and prunes older
 * `retro-pos-*.sqlite` backups beyond `retentionCount` (default 30, minimum 1).
 */
export async function runBackupNow(
  db: Database.Database,
  backupDir: string,
  retentionCount = 30,
): Promise<string> {
  const trimmedDir = backupDir.trim();
  if (!trimmedDir) {
    throw new Error('BACKUP_DIR_REQUIRED');
  }

  const resolvedDir = path.resolve(trimmedDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const targetPath = buildUniqueBackupPath(resolvedDir);
  const tmpPath = `${targetPath}.tmp`;
  try {
    await db.backup(tmpPath);
    await retryOnTransientLock(() => fs.renameSync(tmpPath, targetPath));
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Preserve the original backup failure if temp cleanup hits a cloud-sync lock
    }
    throw err;
  }

  const keepCount = Math.max(1, Number.isFinite(retentionCount) ? Math.floor(retentionCount) : 30);
  const backupFiles = fs
    .readdirSync(resolvedDir)
    .filter((name) => BACKUP_FILE_PATTERN.test(name))
    .sort((a, b) => b.localeCompare(a));

  for (const staleFile of backupFiles.slice(keepCount)) {
    try {
      await retryOnTransientLock(() => fs.unlinkSync(path.join(resolvedDir, staleFile)));
    } catch {
      // Do not fail a committed snapshot if a cloud sync client still holds an old backup open
    }
  }

  return targetPath;
}

export interface BackupStatus {
  lastBackupAt: string | null;
  lastBackupPath: string | null;
  count: number;
}

/**
 * Returns the latest snapshot timestamp, path, and total backup count inside `backupDir`.
 */
export function getBackupStatus(backupDir: string): BackupStatus {
  const trimmed = backupDir.trim();
  if (!trimmed) {
    return { lastBackupAt: null, lastBackupPath: null, count: 0 };
  }

  const resolvedDir = path.resolve(trimmed);
  if (!fs.existsSync(resolvedDir)) {
    return { lastBackupAt: null, lastBackupPath: null, count: 0 };
  }

  let files: string[];
  try {
    files = fs
      .readdirSync(resolvedDir)
      .filter((name) => BACKUP_FILE_PATTERN.test(name))
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return { lastBackupAt: null, lastBackupPath: null, count: 0 };
  }

  if (files.length === 0) {
    return { lastBackupAt: null, lastBackupPath: null, count: 0 };
  }

  let validCount = 0;
  let newestPath: string | null = null;
  let newestMtime: Date | null = null;

  for (const name of files) {
    const fullPath = path.join(resolvedDir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size <= 0) continue;
      validCount += 1;
      if (!newestPath) {
        newestPath = fullPath;
        newestMtime = stat.mtime;
      }
    } catch {
      // Ignore unreadable entries
    }
  }

  return {
    lastBackupAt: newestMtime ? newestMtime.toISOString() : null,
    lastBackupPath: newestPath,
    count: validCount,
  };
}
