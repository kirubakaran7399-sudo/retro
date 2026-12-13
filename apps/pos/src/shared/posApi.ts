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
  OrderWithItems,
  PaymentMethod,
  RestaurantSettings,
  SettledOrderResult,
  StaffSession,
  StaffUser,
  StockMovement,
  TrackingMode,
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

export interface OrderHistoryEntry extends OrderWithItems {
  creditNote: CreditNote | null;
  kots: Kot[];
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
  swiggyOrderCount: number;
  swiggyTotalPaise: number;
  zomatoOrderCount: number;
  zomatoTotalPaise: number;
  aggregatorPayoutTotalPaise: number;
  voidedCount: number;
  creditNoteTotalPaise: number;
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
  isAvailable: boolean;
  ownerPin: string;
}

export interface PosApi {
  verifyPin(pin: string): Promise<StaffSession | null>;
  verifyOwnerPin(pin: string): Promise<StaffUser | null>;
  updateStaffPin(targetStaffId: number, newPin: string, ownerPin: string): Promise<void>;
  listStaff(): Promise<StaffUser[]>;

  getCatalog(): Promise<CatalogData>;
  upsertCategory(input: { id?: number; name: string; sortOrder?: number; ownerPin: string }): Promise<Category>;
  upsertMenuItem(input: UpsertMenuItemInputDto): Promise<MenuItem>;
  toggleMenuItemAvailability(menuItemId: number, isAvailable: boolean, ownerPin: string): Promise<void>;
  importMenuFromJson(payload: MenuImportPayload, ownerPin: string): Promise<ImportStats>;
  importMenuFromCsv(csvText: string, ownerPin: string): Promise<ImportStats>;

  getOpenOrders(): Promise<OrderWithItems[]>;
  getOrderById(orderId: number): Promise<OrderWithItems | null>;
  listRecentOrders(options?: { businessDate?: string; query?: string; limit?: number }): Promise<OrderHistoryEntry[]>;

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
  updateSettings(patch: Partial<Record<keyof RestaurantSettings, string>>, ownerPin: string): Promise<RestaurantSettings>;

  getInventorySummary(): Promise<InventorySummaryDto>;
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

  getDailyReport(businessDate: string): Promise<SalesReportDto>;
  getMonthlyReport(yearMonth: string): Promise<SalesReportDto>;
  exportReportCsv(
    periodType: 'DAILY' | 'MONTHLY',
    periodValue: string,
    saveWithDialog?: boolean,
  ): Promise<{ csv: string; savedPath?: string }>;

  runBackupNow(backupDir?: string, retentionDays?: number): Promise<string>;

  printProforma(orderId: number): Promise<PrintJobOutcome[]>;
  reprintBill(orderId: number): Promise<PrintJobOutcome[]>;
  reprintKot(orderId: number, kotId: number): Promise<PrintJobOutcome[]>;
  testPrint(): Promise<PrintJobOutcome[]>;
  retryPrint(rawBase64: string, label: string): Promise<PrintJobOutcome>;

  selectFolder(defaultPath?: string): Promise<string | null>;
  selectFile(filters?: Array<{ name: string; extensions: string[] }>): Promise<{ path: string; contentText?: string } | null>;
}

declare global {
  interface Window {
    posApi: PosApi;
  }
}
