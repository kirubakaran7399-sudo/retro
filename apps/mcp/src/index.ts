import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../pos/src/main/db/connection';
import { seedDefaultsIfEmpty } from '../../pos/src/main/db/seed';
import { LogoRasterCache } from '../../pos/src/main/printing/escposFormatter';
import { createDefaultPrintTransport, PrintQueue } from '../../pos/src/main/printing/windowsSpooler';
import { getRestaurantSettings } from '../../pos/src/main/services/posQueryService';
import { createPosTools } from './posTools';
import { RetroMcpServer, startStdioMcpServer } from './stdioServer';

function resolveDefaultUserDataDir(): string {
  const override = process.env.RETRO_USER_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  const appData =
    process.env.APPDATA ||
    (process.platform === 'win32'
      ? path.join(os.homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support')
        : path.join(os.homedir(), '.config'));
  return path.join(appData, '@retro', 'pos');
}

function main(): void {
  const userDataDir = resolveDefaultUserDataDir();
  const dbPath = process.env.RETRO_DB_PATH?.trim()
    ? path.resolve(process.env.RETRO_DB_PATH.trim())
    : path.join(userDataDir, 'retro-pos.sqlite');
  const defaultBackupDir = path.join(userDataDir, 'backups');
  const receiptsDir = path.join(userDataDir, 'receipts');
  const menuPhotosDir = path.join(userDataDir, 'menu-photos');
  const exportsDir = path.join(userDataDir, 'exports');

  const db = openDatabase(dbPath);
  seedDefaultsIfEmpty(db);

  const settings = getRestaurantSettings(db);
  if (!settings.backup_dir.trim()) {
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('backup_dir', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(defaultBackupDir);
  }

  const tools = createPosTools({
    db,
    userDataDir,
    defaultBackupDir,
    receiptsDir,
    menuPhotosDir,
    exportsDir,
    logoCache: new LogoRasterCache(),
    printQueue: new PrintQueue(createDefaultPrintTransport()),
  });

  const server = new RetroMcpServer(
    { name: 'retro-pos-mcp-server', version: '0.1.0' },
    tools,
  );

  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    db.close();
  };

  const shutdown = () => {
    void server.drain().finally(() => {
      closeOnce();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  startStdioMcpServer(server, closeOnce);
}

main();
