import { contextBridge, ipcRenderer } from 'electron';
import type { PosApi } from '../shared/posApi';

const posApi: PosApi = {
  verifyPin: (pin) => ipcRenderer.invoke('auth:verifyPin', pin),
  verifyOwnerPin: (pin) => ipcRenderer.invoke('auth:verifyOwnerPin', pin),
  updateStaffPin: (targetStaffId, newPin, ownerPin) =>
    ipcRenderer.invoke('auth:updateStaffPin', targetStaffId, newPin, ownerPin),
  listStaff: () => ipcRenderer.invoke('staff:list'),

  getCatalog: () => ipcRenderer.invoke('menu:getCatalog'),
  upsertCategory: (input) => ipcRenderer.invoke('menu:upsertCategory', input),
  upsertMenuItem: (input) => ipcRenderer.invoke('menu:upsertMenuItem', input),
  toggleMenuItemAvailability: (menuItemId, isAvailable, ownerPin) =>
    ipcRenderer.invoke('menu:toggleAvailability', menuItemId, isAvailable, ownerPin),
  importMenuFromJson: (payload, ownerPin) =>
    ipcRenderer.invoke('menu:importJson', { payload, ownerPin }),
  importMenuFromCsv: (csvText, ownerPin) =>
    ipcRenderer.invoke('menu:importCsv', { csvText, ownerPin }),

  getOpenOrders: () => ipcRenderer.invoke('orders:getOpen'),
  getOrderById: (orderId) => ipcRenderer.invoke('orders:getById', orderId),
  listRecentOrders: (options) => ipcRenderer.invoke('orders:listRecent', options),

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
  updateSettings: (patch, ownerPin) => ipcRenderer.invoke('settings:update', patch, ownerPin),

  getInventorySummary: () => ipcRenderer.invoke('inventory:getSummary'),
  recordStockMovement: (input) => ipcRenderer.invoke('inventory:recordMovement', input),
  upsertInventoryItem: (input) => ipcRenderer.invoke('inventory:upsertItem', input),

  getDailyReport: (businessDate) => ipcRenderer.invoke('reports:getDaily', businessDate),
  getMonthlyReport: (yearMonth) => ipcRenderer.invoke('reports:getMonthly', yearMonth),
  exportReportCsv: (periodType, periodValue, saveWithDialog) =>
    ipcRenderer.invoke('reports:exportCsv', periodType, periodValue, saveWithDialog),

  runBackupNow: (backupDir, retentionDays) =>
    ipcRenderer.invoke('backup:runNow', backupDir, retentionDays),

  printProforma: (orderId) => ipcRenderer.invoke('print:proforma', orderId),
  reprintBill: (orderId) => ipcRenderer.invoke('print:reprintBill', orderId),
  reprintKot: (orderId, kotId) => ipcRenderer.invoke('print:reprintKot', orderId, kotId),
  testPrint: () => ipcRenderer.invoke('print:testPrint'),
  retryPrint: (rawBase64, label) => ipcRenderer.invoke('print:retry', rawBase64, label),

  selectFolder: (defaultPath) => ipcRenderer.invoke('dialog:selectFolder', defaultPath),
  selectFile: (filters) => ipcRenderer.invoke('dialog:selectFile', filters),
};

contextBridge.exposeInMainWorld('posApi', posApi);
