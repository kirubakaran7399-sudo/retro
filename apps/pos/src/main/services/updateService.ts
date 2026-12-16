import { app } from 'electron';
import { autoUpdater, type UpdateInfo } from 'electron-updater';
import type { AppUpdateStatusDto } from '../../shared/posApi';

export interface AppUpdateService {
  getStatus(): AppUpdateStatusDto;
  startBackgroundCheck(): void;
  checkNow(): Promise<AppUpdateStatusDto>;
  installNow(): { ok: boolean; error?: string };
  stop(): void;
}

export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  disableWebInstaller: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface CreateAppUpdateServiceOptions {
  isPackaged?: boolean;
  isPortable?: boolean;
  currentVersion?: string;
  updater?: UpdaterLike;
  initialDelayMs?: number;
  pollIntervalMs?: number;
}

function formatUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  if (/ENOTFOUND|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ETIMEDOUT|ECONNREFUSED|network/i.test(raw)) {
    return 'Cannot check for updates right now (offline or network unavailable).';
  }
  return raw.split('\n')[0]?.trim() || 'Update check failed.';
}

/**
 * Manages background GitHub Releases auto-updates via `electron-updater`.
 * Silently skips checks when offline, in dev mode, or running the Portable build.
 */
export function createAppUpdateService(options: CreateAppUpdateServiceOptions = {}): AppUpdateService {
  const isPackaged = options.isPackaged ?? Boolean(app?.isPackaged);
  const isPortable = options.isPortable ?? Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
  const currentVersion = options.currentVersion ?? (app?.getVersion?.() || '0.1.4-1');
  const supported = isPackaged && !isPortable;

  let status: AppUpdateStatusDto = supported
    ? { state: 'idle', currentVersion }
    : {
        state: 'unsupported',
        currentVersion,
        error: isPortable
          ? 'Auto-update is available in the installed Setup version (Portable requires manual download).'
          : 'Auto-update runs only in the installed desktop app.',
      };

  let inFlightCheck = false;
  let silentCheck = false;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;

  const updater: UpdaterLike | null = supported ? (options.updater ?? (autoUpdater as unknown as UpdaterLike)) : null;

  if (updater) {
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.disableWebInstaller = true;

    updater.on('checking-for-update', () => {
      if (status.state !== 'downloaded') {
        status = { ...status, state: 'checking', error: undefined };
      }
    });

    updater.on('update-available', (info: unknown) => {
      const version = (info as UpdateInfo | undefined)?.version;
      status = {
        state: 'available',
        currentVersion,
        availableVersion: version,
        progressPercent: 0,
        lastCheckedAt: new Date().toISOString(),
      };
    });

    updater.on('download-progress', (progress: unknown) => {
      const pct = Number((progress as { percent?: number } | undefined)?.percent ?? 0);
      status = {
        ...status,
        state: 'downloading',
        progressPercent: Math.max(0, Math.min(100, Math.round(pct))),
        error: undefined,
      };
    });

    updater.on('update-downloaded', (info: unknown) => {
      const version = (info as UpdateInfo | undefined)?.version ?? status.availableVersion;
      status = {
        state: 'downloaded',
        currentVersion,
        availableVersion: version,
        progressPercent: 100,
        lastCheckedAt: new Date().toISOString(),
      };
    });

    updater.on('update-not-available', () => {
      if (status.state !== 'downloaded') {
        status = {
          state: 'up-to-date',
          currentVersion,
          lastCheckedAt: new Date().toISOString(),
        };
      }
    });

    updater.on('error', (err: unknown) => {
      if (status.state === 'downloaded') return;
      if (silentCheck) {
        status = { state: 'idle', currentVersion, lastCheckedAt: new Date().toISOString() };
        return;
      }
      status = {
        state: 'error',
        currentVersion,
        error: formatUpdateError(err),
        lastCheckedAt: new Date().toISOString(),
      };
    });
  }

  async function runCheck(silent: boolean): Promise<AppUpdateStatusDto> {
    if (!updater) {
      return { ...status };
    }
    if (status.state === 'downloaded' || status.state === 'downloading' || inFlightCheck) {
      return { ...status };
    }
    inFlightCheck = true;
    silentCheck = silent;
    status = { ...status, state: 'checking', error: undefined };
    try {
      await updater.checkForUpdates();
    } catch (err) {
      if (status.state !== 'downloaded') {
        status = silent
          ? { state: 'idle', currentVersion, lastCheckedAt: new Date().toISOString() }
          : {
              state: 'error',
              currentVersion,
              error: formatUpdateError(err),
              lastCheckedAt: new Date().toISOString(),
            };
      }
    } finally {
      inFlightCheck = false;
      silentCheck = false;
    }
    return { ...status };
  }

  return {
    getStatus(): AppUpdateStatusDto {
      return { ...status };
    },

    startBackgroundCheck(): void {
      if (!updater) return;
      const delayMs = options.initialDelayMs ?? 15_000;
      const pollMs = options.pollIntervalMs ?? 6 * 60 * 60 * 1000;
      initialTimer = setTimeout(() => {
        void runCheck(true);
      }, delayMs);
      intervalTimer = setInterval(() => {
        void runCheck(true);
      }, pollMs);
    },

    async checkNow(): Promise<AppUpdateStatusDto> {
      return runCheck(false);
    },

    installNow(): { ok: boolean; error?: string } {
      if (!updater) {
        return { ok: false, error: status.error ?? 'Auto-update is not supported in this build.' };
      }
      if (status.state !== 'downloaded') {
        return { ok: false, error: 'No downloaded update is ready to install yet.' };
      }
      setImmediate(() => {
        updater.quitAndInstall(false, true);
      });
      return { ok: true };
    },

    stop(): void {
      if (initialTimer) {
        clearTimeout(initialTimer);
        initialTimer = null;
      }
      if (intervalTimer) {
        clearInterval(intervalTimer);
        intervalTimer = null;
      }
    },
  };
}
