import type {
  Addon,
  Category,
  Channel,
  CreditNote,
  Customer,
  ImportStats,
  InventoryItem,
  InventoryUnit,
  Kot,
  MenuImportPayload,
  MenuItem,
  MenuItemVariant,
  OrderMode,
  OrderStatus,
  OrderWithItems,
  PaymentMethod,
  RestaurantSettings,
  SettledOrderResult,
  Special99OfferStatus,
  StaffSession,
  StaffUser,
  StockMovement,
  TrackingMode,
  WhatsappOutboxItem,
} from '@retro/shared';

export interface MenuItemWithDetails extends MenuItem {
  variants: MenuItemVariant[];
  addonIds: number[];
}

export interface CatalogData {
  categories: Category[];
  items: MenuItemWithDetails[];
  addons: Addon[];
}

export interface PrintJobOutcome {
  label: string;
  ok: boolean;
  timedOut?: boolean;
  error?: string;
  rawBase64?: string;
}

export interface PrinterStatusDto {
  printerName: string;
  status: 'READY' | 'OFFLINE' | 'NOT_FOUND' | 'VIRTUAL_PREVIEW';
  detail?: string;
}

export interface BackupStatusDto {
  lastBackupAt: string | null;
  lastBackupPath: string | null;
  count: number;
}

export interface AppUpdateStatusDto {
  state: 'idle' | 'unsupported' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
  currentVersion: string;
  availableVersion?: string;
  progressPercent?: number;
  error?: string;
  lastCheckedAt?: string;
}

export interface OrderHistoryEntry extends OrderWithItems {
  creditNote: CreditNote | null;
  kots: Kot[];
  whatsappOutbox?: WhatsappOutboxItem | null;
}

export interface InventorySummaryDto {
  items: InventoryItem[];
  totalStockWorthPaise: number;
  lowStockCount: number;
}

export interface TopReportItemDto {
  menuItemId: number;
  variantId: number | null;
  itemName: string;
  qty: number;
  revenuePaise: number;
}

export interface SalesReportDto {
  periodType: 'DAILY' | 'MONTHLY';
  periodValue: string;
  directOrderCount: number;
  directGrossPaise: number;
  directDiscountPaise: number;
  directTaxablePaise: number;
  directCgstPaise: number;
  directSgstPaise: number;
  directRoundOffPaise: number;
  directTotalPaise: number;
  cashTotalPaise: number;
  upiTotalPaise: number;
  cardTotalPaise: number;
  swiggyOrderCount: number;
  swiggyTotalPaise: number;
  zomatoOrderCount: number;
  zomatoTotalPaise: number;
  aggregatorPayoutTotalPaise: number;
  voidedCount: number;
  creditNoteTotalPaise: number;
  directCreditNoteTotalPaise: number;
  aggregatorCreditNoteTotalPaise: number;
  creditNoteTaxablePaise: number;
  creditNoteCgstPaise: number;
  creditNoteSgstPaise: number;
  netPayableGstPaise: number;
  creditNotes: CreditNote[];
  topItems: TopReportItemDto[];
}

export interface OrderItemAddonInputDto {
  addonId: number;
  qtyPerItem?: number;
}

export interface OrderItemInputDto {
  orderItemId?: number;
  menuItemId: number;
  variantId?: number | null;
  qty: number;
  discountPaise?: number;
  notes?: string | null;
  addons?: OrderItemAddonInputDto[];
}

export interface SaveOpenOrderInputDto {
  orderId?: number;
  channel: 'DINE_IN' | 'TAKEAWAY';
  orderMode: 'TABLE_TAB' | 'COUNTER_PAY';
  tableNumber?: string | null;
  staffId: number;
  items: OrderItemInputDto[];
  packagingPaise?: number;
  discountPaise?: number;
  ownerPin?: string;
  skipKot?: boolean;
}

export interface PaymentInputDto {
  method: PaymentMethod;
  amountPaise: number;
  cashTenderedPaise?: number | null;
  reference?: string | null;
}

export interface SettleOrderInputDto {
  orderId?: number;
  channel?: Channel;
  orderMode?: OrderMode;
  tableNumber?: string | null;
  externalAggregatorId?: string | null;
  staffId: number;
  items?: OrderItemInputDto[];
  packagingPaise?: number;
  discountPaise?: number;
  ownerPin?: string;
  payments?: PaymentInputDto[];
  customerPhone?: string | null;
  customerName?: string | null;
}

export interface UpsertMenuItemInputDto {
  id?: number;
  categoryId: number;
  name: string;
  shortCode?: string | null;
  dineInPricePaise: number;
  takeawayPricePaise: number;
  swiggyPricePaise: number;
  zomatoPricePaise: number;
  stockItemId?: number | null;
  addonIds?: number[];
  isAvailable: boolean;
  isVeg?: boolean;
  photoPath?: string | null;
  ownerPin: string;
}

export interface UpsertVariantInputDto {
  id?: number;
  menuItemId: number;
  name: string;
  dineInPricePaise: number;
  takeawayPricePaise?: number;
  swiggyPricePaise?: number;
  zomatoPricePaise?: number;
  stockItemId?: number | null;
  isActive?: boolean;
  ownerPin: string;
}

export interface UpsertAddonInputDto {
  id?: number;
  name: string;
  pricePaise: number;
  stockItemId?: number | null;
  isGlobal: boolean;
  isActive?: boolean;
  ownerPin: string;
}

export interface PosApi {
  verifyPin(pin: string): Promise<StaffSession | null>;
  verifyOwnerPin(pin: string): Promise<StaffUser | null>;
  lock?(): Promise<void>;
  updateStaffPin(targetStaffId: number, newPin: string, ownerPin: string): Promise<void>;
  listStaff(ownerPin: string): Promise<StaffUser[]>;

  getCatalog(): Promise<CatalogData>;
  getSpecial99OfferStatus(): Promise<Special99OfferStatus>;
  setSpecial99OfferActive(active: boolean, ownerPin: string): Promise<Special99OfferStatus>;
  upsertCategory(input: { id?: number; name: string; sortOrder?: number; ownerPin: string }): Promise<Category>;
  upsertMenuItem(input: UpsertMenuItemInputDto): Promise<MenuItem>;
  upsertMenuItemVariant(input: UpsertVariantInputDto): Promise<MenuItemVariant>;
  upsertAddon(input: UpsertAddonInputDto): Promise<Addon>;
  toggleMenuItemAvailability(
    menuItemId: number,
    isAvailable: boolean,
    auth: string | { staffId?: number; ownerPin?: string },
  ): Promise<void>;
  uploadMenuPhoto(menuItemId: number, sourcePath: string, ownerPin: string): Promise<MenuItem>;
  removeMenuPhoto(menuItemId: number, ownerPin: string): Promise<MenuItem>;
  getMenuPhotoDataUrl(photoPath: string): Promise<string | null>;
  importMenuFromJson(payload: MenuImportPayload, ownerPin: string): Promise<ImportStats>;
  importMenuFromCsv(csvText: string, ownerPin: string): Promise<ImportStats>;

  getOpenOrders(): Promise<OrderWithItems[]>;
  getOrderById(orderId: number): Promise<OrderWithItems | null>;
  listRecentOrders(options?: {
    businessDate?: string;
    query?: string;
    status?: OrderStatus;
    limit?: number;
  }): Promise<OrderHistoryEntry[]>;
  countRecentOrders(options?: {
    businessDate?: string;
    query?: string;
    status?: OrderStatus;
  }): Promise<number>;

  saveOpenOrder(input: SaveOpenOrderInputDto): Promise<{ order: OrderWithItems; printResults: PrintJobOutcome[] }>;
  moveOrMergeTable(fromOrderId: number, targetTableNumber: string, staffId: number): Promise<OrderWithItems>;
  cancelKotItem(
    orderId: number,
    orderItemId: number,
    newQty: number,
    reason: string,
    ownerPin: string,
  ): Promise<{ order: OrderWithItems; cancelKot: Kot; printResults: PrintJobOutcome[] }>;
  settleOrder(input: SettleOrderInputDto): Promise<{ result: SettledOrderResult; printResults: PrintJobOutcome[] }>;
  voidOrderWithCreditNote(
    orderId: number,
    reason: string,
    restoreStock: boolean,
    ownerPin: string,
  ): Promise<{ order: OrderWithItems; creditNote: CreditNote; printResults: PrintJobOutcome[] }>;
  resetTestOrdersForLaunchDay(ownerPin: string): Promise<void>;

  lookupCustomerByPhone(phone: string): Promise<Customer | null>;
  getSettings(): Promise<RestaurantSettings>;
  getOwnerSettings(ownerPin: string): Promise<RestaurantSettings>;
  updateSettings(patch: Partial<Record<keyof RestaurantSettings, string>>, ownerPin: string): Promise<RestaurantSettings>;

  getInventorySummary(ownerPin: string): Promise<InventorySummaryDto>;
  recordStockMovement(input: {
    inventoryItemId: number;
    movementType: 'PURCHASE' | 'WASTAGE' | 'ADJUSTMENT';
    qty: number;
    unitCostPaise?: number;
    note?: string;
    ownerPin: string;
  }): Promise<{ item: InventoryItem; movement: StockMovement }>;
  upsertInventoryItem(input: {
    id?: number;
    name: string;
    unit: InventoryUnit;
    currentQty?: number;
    unitCostPaise: number;
    lowStockThreshold: number;
    trackingMode: TrackingMode;
    ownerPin: string;
  }): Promise<InventoryItem>;

  getDailyReport(businessDate: string, ownerPin: string): Promise<SalesReportDto>;
  getMonthlyReport(yearMonth: string, ownerPin: string): Promise<SalesReportDto>;
  exportReportCsv(
    periodType: 'DAILY' | 'MONTHLY',
    periodValue: string,
    ownerPin: string,
    saveWithDialog?: boolean,
  ): Promise<{ csv: string; savedPath?: string }>;

  runBackupNow(ownerPin: string, backupDir?: string, retentionDays?: number): Promise<string>;
  getBackupStatus(ownerPin: string, backupDir?: string): Promise<BackupStatusDto>;

  printProforma(orderId: number): Promise<PrintJobOutcome[]>;
  reprintBill(orderId: number): Promise<PrintJobOutcome[]>;
  reprintKot(orderId: number, kotId: number): Promise<PrintJobOutcome[]>;
  reprintCreditNote(orderId: number): Promise<PrintJobOutcome[]>;
  printDailyZReport(businessDate: string, ownerPin: string): Promise<PrintJobOutcome[]>;
  getPrinterStatus(printerName?: string): Promise<PrinterStatusDto>;
  testPrint(
    printerNameOrOverrides?:
      | string
      | { printerName?: string; currencySymbol?: string; logoPath?: string },
  ): Promise<PrintJobOutcome[]>;
  retryPrint(rawBase64: string, label: string): Promise<PrintJobOutcome>;
  onPrintOutcome(callback: (outcome: PrintJobOutcome) => void): () => void;
  retryWhatsappReceipt(outboxId: number): Promise<WhatsappOutboxItem>;

  selectFolder(defaultPath?: string): Promise<string | null>;
  selectFile(
    filters?: Array<{ name: string; extensions: string[] }>,
  ): Promise<{ path: string; contentText?: string; imageDataUrl?: string } | null>;

  getUpdateStatus(ownerPin: string): Promise<AppUpdateStatusDto>;
  checkForUpdates(ownerPin: string): Promise<AppUpdateStatusDto>;
  installUpdate(ownerPin: string): Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    posApi: PosApi;
  }
}
