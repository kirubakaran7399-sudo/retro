import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import type Database from 'better-sqlite3';
import { openDatabase } from './db/connection';
import { seedDefaultsIfEmpty } from './db/seed';
import { registerIpcHandlers, unregisterIpcHandlers } from './ipc/handlers';
import { runBackupNow } from './services/backupService';
import { getRestaurantSettings } from './services/posQueryService';
import { createAppUpdateService, type AppUpdateService } from './services/updateService';
import { startWhatsappWorker, type WhatsappWorkerHandle } from './services/whatsappService';
import { capturePosException, initMainSentry } from './telemetry/sentry';

let mainWindow: BrowserWindow | null = null;
let db: Database.Database | null = null;
let backupTimer: ReturnType<typeof setInterval> | null = null;
let initialBackupTimer: ReturnType<typeof setTimeout> | null = null;
let whatsappWorker: WhatsappWorkerHandle | null = null;
let updateService: AppUpdateService | null = null;

function todayStamp(): string {
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

function hasBackupForToday(backupDir: string): boolean {
  if (!fs.existsSync(backupDir)) {
    return false;
  }
  const prefix = `retro-pos-${todayStamp()}-`;
  try {
    return fs.readdirSync(backupDir).some((name) => name.startsWith(prefix) && name.endsWith('.sqlite'));
  } catch {
    return false;
  }
}

async function maybeRunScheduledDailyBackup(database: Database.Database, defaultBackupDir: string): Promise<void> {
  try {
    const settings = getRestaurantSettings(database);
    const targetDir = settings.backup_dir.trim() || defaultBackupDir;
    if (!targetDir || hasBackupForToday(targetDir)) {
      return;
    }
    await runBackupNow(database, targetDir, settings.backup_retention_days);
  } catch (err) {
    console.error('[POS] Scheduled daily backup failed:', err);
    capturePosException(err, { area: 'scheduled-backup' });
  }
}

function findLegacyProgramFilesExe(): string | null {
  if (process.platform !== 'win32' || !app.isPackaged) {
    return null;
  }
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData) {
    return null;
  }
  const execLower = path.resolve(process.execPath).toLowerCase();
  const localPrefix = path.resolve(localAppData).toLowerCase() + path.sep;
  if (!execLower.startsWith(localPrefix)) {
    return null;
  }
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(
    (dir): dir is string => Boolean(dir?.trim()),
  );
  for (const root of new Set(roots.map((dir) => path.resolve(dir)))) {
    const candidate = path.join(root, 'The Retro Cafeteria POS', 'The Retro Cafeteria POS.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function createMainWindow(): BrowserWindow {
  const iconPath = path.join(__dirname, 'retro-icon.png');
  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 700,
    autoHideMenuBar: true,
    backgroundColor: '#FBF6EE',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    title: 'The Retro Cafeteria POS',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.maximize();
  win.once('ready-to-show', () => {
    if (!win.isMaximized()) {
      win.maximize();
    }
    win.show();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  initMainSentry(app.getVersion(), app.isPackaged);

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    const userDataDir = app.getPath('userData');
    const dbPath = path.join(userDataDir, 'retro-pos.sqlite');
    const defaultBackupDir = path.join(userDataDir, 'backups');
    const receiptsDir = path.join(userDataDir, 'receipts');
    const menuPhotosDir = path.join(userDataDir, 'menu-photos');

    const resourcesDir = app.isPackaged
      ? path.join(process.resourcesPath, 'resources')
      : path.resolve(__dirname, '../../resources');

    db = openDatabase(dbPath);
    seedDefaultsIfEmpty(db, { userDataDir, resourcesDir });

    const settings = getRestaurantSettings(db);
    if (!settings.backup_dir.trim()) {
      db.prepare(
        `INSERT INTO settings (key, value) VALUES ('backup_dir', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(defaultBackupDir);
    }

    whatsappWorker = startWhatsappWorker(db, receiptsDir);
    updateService = createAppUpdateService();

    registerIpcHandlers(db, {
      getWindow: () => mainWindow,
      defaultBackupDir,
      receiptsDir,
      menuPhotosDir,
      updateService,
      triggerWhatsappWorker: () => {
        void whatsappWorker?.triggerNow();
      },
    });

    Menu.setApplicationMenu(null);
    mainWindow = createMainWindow();
    updateService.startBackgroundCheck();

    const legacyExe = findLegacyProgramFilesExe();
    if (legacyExe && mainWindow) {
      const targetWin = mainWindow;
      targetWin.once('ready-to-show', () => {
        void dialog
          .showMessageBox(targetWin, {
            type: 'warning',
            title: 'Older Version Still Installed',
            message: 'An older copy of The Retro Cafeteria POS (v0.1.2) is still installed in Program Files.',
            detail:
              'Opening the old Program Files shortcut can trigger a repeated update loop. Click "Open Installed Apps" to uninstall the older Program Files entry.\n\n' +
              `Legacy path: ${legacyExe}`,
            buttons: ['Open Installed Apps', 'Remind Me Later'],
            defaultId: 0,
            cancelId: 1,
          })
          .then(({ response }) => {
            if (response === 0) {
              void shell.openExternal('ms-settings:appsfeatures');
            }
          })
          .catch(() => undefined);
      });
    }

    // Schedule daily automated SQLite .backup() check
    const activeDb = db;
    initialBackupTimer = setTimeout(() => {
      void maybeRunScheduledDailyBackup(activeDb, defaultBackupDir);
    }, 15_000);
    backupTimer = setInterval(() => {
      void maybeRunScheduledDailyBackup(activeDb, defaultBackupDir);
    }, 6 * 60 * 60 * 1000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  }).catch((err) => {
    console.error('[POS] Startup failed:', err);
    capturePosException(err, { area: 'app.whenReady' });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    unregisterIpcHandlers();
    if (initialBackupTimer) clearTimeout(initialBackupTimer);
    if (backupTimer) clearInterval(backupTimer);
    if (whatsappWorker) {
      whatsappWorker.stop();
      whatsappWorker = null;
    }
    if (updateService) {
      updateService.stop();
      updateService = null;
    }
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors during shutdown
      }
      db = null;
    }
  });
}
