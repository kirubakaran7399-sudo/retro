import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

function resolveSchemaSqlPath(): string {
  const candidates = [
    path.join(__dirname, 'schema.sql'),
    path.resolve(__dirname, '../../src/main/db/schema.sql'),
    path.resolve(process.cwd(), 'src/main/db/schema.sql'),
    path.resolve(process.cwd(), 'apps/pos/src/main/db/schema.sql'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Unable to locate schema.sql. Checked: ${candidates.join(', ')}`);
}

/**
 * Opens a SQLite database in WAL mode with foreign keys enabled and busy_timeout = 5000ms,
 * and idempotently applies the 18-table POS schema.
 */
export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const schemaSql = fs.readFileSync(resolveSchemaSqlPath(), 'utf-8');
  db.exec(schemaSql);

  return db;
}
