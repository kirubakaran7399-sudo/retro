import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../db/connection';
import { seedDefaultsIfEmpty } from '../db/seed';
import { PrintQueue } from '../printing/windowsSpooler';

type HandlerFn = (event: unknown, ...args: unknown[]) => unknown;
const registeredHandlers = new Map<string, HandlerFn>();

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    getVersion: () => '0.1.9',
    isPackaged: false,
  },
  BrowserWindow: {
    getFocusedWindow: () => null,
    getAllWindows: () => [],
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  },
  ipcMain: {
    handle: (channel: string, handler: HandlerFn) => {
      registeredHandlers.set(channel, handler);
    },
    removeHandler: (channel: string) => {
      registeredHandlers.delete(channel);
    },
  },
}));

import { registerIpcHandlers, unregisterIpcHandlers } from '../ipc/handlers';

function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const fn = registeredHandlers.get(channel);
  if (!fn) {
    throw new Error(`Handler not registered: ${channel}`);
  }
  return Promise.resolve().then(() => fn({}, ...args));
}

describe('IPC Zod validation, print:retry hardening, and session auth (Bugs #1, #2, #10)', () => {
  let tempDir = '';
  let sentLabels: string[] = [];
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    registeredHandlers.clear();
    sentLabels = [];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ipc-sec-'));
    db = openDatabase(path.join(tempDir, 'pos.sqlite'));
    seedDefaultsIfEmpty(db);

    const mockQueue = new PrintQueue({
      sendRaw: async (_printerName, _data) => {
        sentLabels.push('ok');
      },
    });
    registerIpcHandlers(db, {
      printQueue: mockQueue,
      defaultBackupDir: path.join(tempDir, 'backups'),
      receiptsDir: path.join(tempDir, 'receipts'),
      menuPhotosDir: path.join(tempDir, 'menu-photos'),
    });
  });

  afterEach(() => {
    unregisterIpcHandlers();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('Bug #1: rejects malformed IPC payloads with INVALID_IPC_PAYLOAD', async () => {
    await expect(invoke('orders:getById', -1)).rejects.toThrow('INVALID_IPC_PAYLOAD');
    await expect(invoke('orders:saveOpen', { channel: 'INVALID', items: [] })).rejects.toThrow(
      'INVALID_IPC_PAYLOAD',
    );
    await expect(invoke('orders:settle', { staffId: 'not-a-number' })).rejects.toThrow(
      'INVALID_IPC_PAYLOAD',
    );
    await expect(invoke('reports:getDaily', '2026/12/20', '1234')).rejects.toThrow(
      'INVALID_IPC_PAYLOAD',
    );
    await expect(invoke('settings:update', { unknown_key: 'bad' }, '1234')).rejects.toThrow(
      'INVALID_IPC_PAYLOAD',
    );
    await expect(
      invoke('inventory:recordMovement', {
        inventoryItemId: 1,
        movementType: 'BAD',
        qty: 1,
        ownerPin: '1234',
      }),
    ).rejects.toThrow('INVALID_IPC_PAYLOAD');
  });

  it('Bug #2: hardens print:retry with auth, strict base64, size cap, ESC @ header, and label sanitization', async () => {
    const validEscPos = Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.from('Test\n')]).toString(
      'base64',
    );

    // Unauthenticated rejected
    await expect(invoke('print:retry', validEscPos, 'Bill 1')).rejects.toThrow('UNAUTHORIZED_STAFF');

    // Login as cashier
    const session = await invoke('auth:verifyPin', '0000');
    expect(session).toMatchObject({ role: 'CASHIER' });

    // Non-ESC/POS rejected
    const plain = Buffer.from('hello world').toString('base64');
    await expect(invoke('print:retry', plain, 'Bill 1')).rejects.toThrow('INVALID_PRINT_PAYLOAD');

    // Invalid base64 rejected
    await expect(invoke('print:retry', 'not!base64', 'Bill 1')).rejects.toThrow('INVALID_IPC_PAYLOAD');

    // Oversized (> 512 KB) rejected
    const tooLarge = Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.alloc(512 * 1024)]).toString(
      'base64',
    );
    await expect(invoke('print:retry', tooLarge, 'Huge')).rejects.toThrow('INVALID_IPC_PAYLOAD');

    // Valid ESC @ succeeds and sanitizes control chars in label
    const outcome = (await invoke('print:retry', validEscPos, 'KOT #1\r\n\x1bBAD')) as {
      ok: boolean;
      label: string;
    };
    expect(outcome.ok).toBe(true);
    expect(outcome.label).toBe('KOT #1 BAD');
    expect(sentLabels).toHaveLength(1);

    // Lock clears active session
    await invoke('auth:lock');
    await expect(invoke('print:retry', validEscPos, 'Bill 2')).rejects.toThrow('UNAUTHORIZED_STAFF');
  });

  it('Bug #10: blocks spoofed staffId on menu:toggleAvailability without matching active session', async () => {
    const cashier = db.prepare(`SELECT id FROM staff_users WHERE role = 'CASHIER'`).get() as {
      id: number;
    };
    const item = db.prepare(`SELECT id FROM menu_items WHERE is_available = 1 LIMIT 1`).get() as {
      id: number;
    };

    // Unauthenticated spoof fails
    await expect(
      invoke('menu:toggleAvailability', item.id, false, { staffId: cashier.id }),
    ).rejects.toThrow('UNAUTHORIZED_STAFF');

    // Login as cashier -> matching staffId succeeds, mismatched fails
    await invoke('auth:verifyPin', '0000');
    const owner = db.prepare(`SELECT id FROM staff_users WHERE role = 'OWNER'`).get() as {
      id: number;
    };
    await expect(
      invoke('menu:toggleAvailability', item.id, false, { staffId: owner.id }),
    ).rejects.toThrow('UNAUTHORIZED_STAFF');

    await invoke('menu:toggleAvailability', item.id, false, { staffId: cashier.id });
    const row = db.prepare(`SELECT is_available FROM menu_items WHERE id = ?`).get(item.id) as {
      is_available: number;
    };
    expect(row.is_available).toBe(0);

    // Owner PIN bypasses session check (and wrong PIN still fails with INVALID_OWNER_PIN)
    await invoke('auth:lock');
    await expect(
      invoke('menu:toggleAvailability', item.id, true, { ownerPin: '' }),
    ).rejects.toThrow('INVALID_OWNER_PIN');
    await invoke('menu:toggleAvailability', item.id, true, { ownerPin: '1234' });
    const restored = db.prepare(`SELECT is_available FROM menu_items WHERE id = ?`).get(item.id) as {
      is_available: number;
    };
    expect(restored.is_available).toBe(1);
  });
});
