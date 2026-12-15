import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.1.1' } }));
vi.mock('electron-updater', () => ({ autoUpdater: {} }));

import { createAppUpdateService, type UpdaterLike } from '../services/updateService';

function makeUpdater(checkImpl?: () => Promise<unknown>) {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const updater: UpdaterLike & { emit: (e: string, ...a: unknown[]) => void } = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableWebInstaller: false,
    on: (event, listener) => listeners.set(event, listener),
    checkForUpdates: vi.fn(checkImpl ?? (async () => undefined)),
    quitAndInstall: vi.fn(),
    emit: (e, ...a) => listeners.get(e)?.(...a),
  };
  return updater;
}

describe('updateService', () => {
  it('reports unsupported in dev mode and Portable builds', () => {
    const dev = createAppUpdateService({ isPackaged: false, currentVersion: '0.1.1' });
    expect(dev.getStatus().state).toBe('unsupported');
    expect(dev.installNow().ok).toBe(false);

    const portable = createAppUpdateService({ isPackaged: true, isPortable: true, currentVersion: '0.1.1' });
    expect(portable.getStatus().state).toBe('unsupported');
    expect(portable.getStatus().error).toMatch(/Portable/);
  });

  it('keeps silent background checks quiet offline but surfaces manual check errors', async () => {
    vi.useFakeTimers();
    const updater = makeUpdater(async () => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED');
    });
    const svc = createAppUpdateService({ isPackaged: true, isPortable: false, currentVersion: '0.1.1', updater, initialDelayMs: 10 });
    expect(updater.autoDownload).toBe(true);
    expect(updater.disableWebInstaller).toBe(true);

    svc.startBackgroundCheck();
    await vi.advanceTimersByTimeAsync(20);
    expect(svc.getStatus().state).toBe('idle');
    svc.stop();
    vi.useRealTimers();

    const manual = await svc.checkNow();
    expect(manual.state).toBe('error');
    expect(manual.error).toMatch(/offline/i);
  });

  it('tracks available -> downloading -> downloaded and installs only when ready', async () => {
    const updater = makeUpdater();
    const svc = createAppUpdateService({ isPackaged: true, isPortable: false, currentVersion: '0.1.1', updater });

    expect(svc.installNow()).toEqual({ ok: false, error: 'No downloaded update is ready to install yet.' });

    updater.emit('update-available', { version: '0.1.2' });
    expect(svc.getStatus()).toMatchObject({ state: 'available', availableVersion: '0.1.2' });

    updater.emit('download-progress', { percent: 142.7 });
    expect(svc.getStatus()).toMatchObject({ state: 'downloading', progressPercent: 100 });

    updater.emit('update-downloaded', { version: '0.1.2' });
    expect(svc.getStatus()).toMatchObject({ state: 'downloaded', availableVersion: '0.1.2' });

    // A later error must not wipe the ready-to-install state
    updater.emit('error', new Error('boom'));
    expect(svc.getStatus().state).toBe('downloaded');

    expect(svc.installNow()).toEqual({ ok: true });
    await new Promise((r) => setImmediate(r));
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });
});
