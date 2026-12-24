import '@sentry/electron/preload';
import { contextBridge, ipcRenderer } from 'electron';
import type { PosApi, PrintJobOutcome } from '../shared/posApi';

const posApi: PosApi = {
  verifyPin: (pin) => ipcRenderer.invoke('auth:verifyPin', pin),
  verifyOwnerPin: (pin) => ipcRenderer.invoke('auth:verifyOwnerPin', pin),
  lock: () => ipcRenderer.invoke('auth:lock'),
  updateStaffPin: (targetStaffId, newPin, ownerPin) =>
    ipcRenderer.invoke('auth:updateStaffPin', targetStaffId, newPin, ownerPin),
  listStaff: (ownerPin) => ipcRenderer.invoke('staff:list', ownerPin),

  getCatalog: () => ipcRenderer.invoke('menu:getCatalog'),
  getSpecial99OfferStatus: () => ipcRenderer.invoke('menu:getSpecial99Status'),
  setSpecial99OfferActive: (active, ownerPin) =>
    ipcRenderer.invoke('menu:setSpecial99Active', { active, ownerPin }),
  upsertCategory: (input) => ipcRenderer.invoke('menu:upsertCategory', input),
  upsertMenuItem: (input) => ipcRenderer.invoke('menu:upsertMenuItem', input),
  upsertMenuItemVariant: (input) => ipcRenderer.invoke('menu:upsertVariant', input),
  upsertAddon: (input) => ipcRenderer.invoke('menu:upsertAddon', input),
  toggleMenuItemAvailability: (menuItemId, isAvailable, auth) =>
    ipcRenderer.invoke('menu:toggleAvailability', menuItemId, isAvailable, auth),
  uploadMenuPhoto: (menuItemId, sourcePath, ownerPin) =>
    ipcRenderer.invoke('menu:uploadPhoto', menuItemId, sourcePath, ownerPin),
  removeMenuPhoto: (menuItemId, ownerPin) =>
    ipcRenderer.invoke('menu:removePhoto', menuItemId, ownerPin),
  getMenuPhotoDataUrl: (photoPath) =>
    ipcRenderer.invoke('menu:getPhotoDataUrl', photoPath),
  importMenuFromJson: (payload, ownerPin) =>
    ipcRenderer.invoke('menu:importJson', { payload, ownerPin }),
  importMenuFromCsv: (csvText, ownerPin) =>
    ipcRenderer.invoke('menu:importCsv', { csvText, ownerPin }),

  getOpenOrders: () => ipcRenderer.invoke('orders:getOpen'),
  getOrderById: (orderId) => ipcRenderer.invoke('orders:getById', orderId),
  listRecentOrders: (options) => ipcRenderer.invoke('orders:listRecent', options),
  countRecentOrders: (options) => ipcRenderer.invoke('orders:countRecent', options),

  saveOpenOrder: (input) => ipcRenderer.invoke('orders:saveOpen', input),
  moveOrMergeTable: (fromOrderId, targetTableNumber, staffId) =>
    ipcRenderer.invoke('orders:moveOrMergeTable', fromOrderId, targetTableNumber, staffId),
  cancelKotItem: (orderId, orderItemId, newQty, reason, ownerPin) =>
    ipcRenderer.invoke('orders:cancelKotItem', orderId, orderItemId, newQty, reason, ownerPin),
  settleOrder: (input) => ipcRenderer.invoke('orders:settle', input),
  voidOrderWithCreditNote: (orderId, reason, restoreStock, ownerPin) =>
    ipcRenderer.invoke('orders:voidWithCreditNote', orderId, reason, restoreStock, ownerPin),
  resetTestOrdersForLaunchDay: (ownerPin) =>
    ipcRenderer.invoke('orders:resetForLaunchDay', ownerPin),

  lookupCustomerByPhone: (phone) => ipcRenderer.invoke('customers:lookupByPhone', phone),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getOwnerSettings: (ownerPin) => ipcRenderer.invoke('settings:getOwner', ownerPin),
  updateSettings: (patch, ownerPin) => ipcRenderer.invoke('settings:update', patch, ownerPin),

  getInventorySummary: (ownerPin) => ipcRenderer.invoke('inventory:getSummary', ownerPin),
  recordStockMovement: (input) => ipcRenderer.invoke('inventory:recordMovement', input),
  upsertInventoryItem: (input) => ipcRenderer.invoke('inventory:upsertItem', input),

  getDailyReport: (businessDate, ownerPin) => ipcRenderer.invoke('reports:getDaily', businessDate, ownerPin),
  getMonthlyReport: (yearMonth, ownerPin) => ipcRenderer.invoke('reports:getMonthly', yearMonth, ownerPin),
  exportReportCsv: (periodType, periodValue, ownerPin, saveWithDialog) =>
    ipcRenderer.invoke('reports:exportCsv', periodType, periodValue, ownerPin, saveWithDialog),

  runBackupNow: (ownerPin, backupDir, retentionDays) =>
    ipcRenderer.invoke('backup:runNow', ownerPin, backupDir, retentionDays),
  getBackupStatus: (ownerPin, backupDir) =>
    ipcRenderer.invoke('backup:getStatus', ownerPin, backupDir),

  printProforma: (orderId) => ipcRenderer.invoke('print:proforma', orderId),
  reprintBill: (orderId) => ipcRenderer.invoke('print:reprintBill', orderId),
  reprintKot: (orderId, kotId) => ipcRenderer.invoke('print:reprintKot', orderId, kotId),
  reprintCreditNote: (orderId) => ipcRenderer.invoke('print:reprintCreditNote', orderId),
  printDailyZReport: (businessDate, ownerPin) =>
    ipcRenderer.invoke('print:dailyZReport', businessDate, ownerPin),
  getPrinterStatus: (printerName) => ipcRenderer.invoke('print:getPrinterStatus', printerName),
  testPrint: (printerName) => ipcRenderer.invoke('print:testPrint', printerName),
  retryPrint: (rawBase64, label) => ipcRenderer.invoke('print:retry', rawBase64, label),
  onPrintOutcome: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, outcome: PrintJobOutcome) => callback(outcome);
    ipcRenderer.on('print:outcome', listener);
    return () => ipcRenderer.removeListener('print:outcome', listener);
  },
  retryWhatsappReceipt: (outboxId) => ipcRenderer.invoke('whatsapp:retry', outboxId),

  selectFolder: (defaultPath) => ipcRenderer.invoke('dialog:selectFolder', defaultPath),
  selectFile: (filters) => ipcRenderer.invoke('dialog:selectFile', filters),

  getUpdateStatus: (ownerPin) => ipcRenderer.invoke('updates:getStatus', ownerPin),
  checkForUpdates: (ownerPin) => ipcRenderer.invoke('updates:check', ownerPin),
  installUpdate: (ownerPin) => ipcRenderer.invoke('updates:install', ownerPin),
};

contextBridge.exposeInMainWorld('posApi', posApi);
