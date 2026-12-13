import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

const BACKUP_FILE_PATTERN = /^retro-pos-.*\.sqlite$/;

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
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }

  const keepCount = Math.max(1, Number.isFinite(retentionCount) ? Math.floor(retentionCount) : 30);
  const backupFiles = fs
    .readdirSync(resolvedDir)
    .filter((name) => BACKUP_FILE_PATTERN.test(name))
    .sort((a, b) => b.localeCompare(a));

  for (const staleFile of backupFiles.slice(keepCount)) {
    fs.unlinkSync(path.join(resolvedDir, staleFile));
  }

  return targetPath;
}
