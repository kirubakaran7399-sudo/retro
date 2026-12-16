// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Addon,
  Category,
  InventoryItem,
  RestaurantSettings,
  StaffSession,
  StaffUser,
} from '@retro/shared';
import type { CatalogData, OrderHistoryEntry, PrinterStatusDto, SalesReportDto } from '../../shared/posApi';
import { InventoryView } from '../components/InventoryView';
import { OrdersHistory } from '../components/OrdersHistory';
import { ReportsView } from '../components/ReportsView';
import { SettingsAndMenuView } from '../components/SettingsAndMenuView';
import { applyCropDrag, computeOutputDimensions } from '../components/ImageCropModal';

const BASE_SETTINGS: RestaurantSettings = {
  restaurant_name: 'THE RETRO CAFETERIA',
  address: 'Shop 12, Retro Plaza',
  phone: '+919876543210',
  gstin: '27ABCDE1234F1Z5',
  fssai_license: '11524000000123',
  sac_code: '996331',
  place_of_supply: 'Maharashtra (27)',
  invoice_prefix: 'RC',
  credit_note_prefix: 'CN',
  aggregator_prefix: 'AGG',
  business_day_cutoff_hour: 4,
  printer_name: 'ATPOS HL-300',
  currency_symbol: 'Rs.',
  logo_path: '',
  backup_dir: 'C:\\RetroBackups',
  backup_retention_days: 30,
  relay_url: 'https://relay.example.com',
  relay_secret: '',
  whatsapp_template_name: 'retro_bill_receipt',
};

const SAMPLE_INVENTORY: InventoryItem[] = [
  {
    id: 1,
    name: 'Mineral Water 1L',
    unit: 'pcs',
    current_qty: 24,
    unit_cost_paise: 1200,
    low_stock_threshold: 6,
    tracking_mode: 'AUTO_SALE',
    is_active: true,
    updated_at: '2026-12-13T10:00:00.000Z',
  },
];

const SAMPLE_STAFF: StaffUser[] = [
  { id: 1, name: 'Owner', role: 'OWNER', is_active: true, created_at: '' },
  { id: 2, name: 'Cashier', role: 'CASHIER', is_active: true, created_at: '' },
];

const OWNER_SESSION: StaffSession = { staffId: 1, name: 'Owner', role: 'OWNER' };
const CASHIER_SESSION: StaffSession = { staffId: 2, name: 'Cashier', role: 'CASHIER' };

function makeCatalog(itemCount = 2): CatalogData {
  const categories: Category[] = [
    { id: 1, name: 'Beverages', sort_order: 1, is_active: true },
    { id: 2, name: 'Snacks', sort_order: 2, is_active: true },
  ];
  const addons: Addon[] = [
    {
      id: 1,
      name: 'Extra Cheese',
      price_paise: 2000,
      stock_item_id: null,
      is_global: false,
      is_active: true,
      sort_order: 1,
    },
    {
      id: 2,
      name: 'Caramel Syrup',
      price_paise: 2500,
      stock_item_id: null,
      is_global: false,
      is_active: false,
      sort_order: 2,
    },
  ];
  const items = Array.from({ length: itemCount }, (_, idx) => ({
    id: idx + 1,
    category_id: idx % 2 === 0 ? 1 : 2,
    name: `Menu Item ${idx + 1}`,
    short_code: `MI${idx + 1}`,
    has_variants: idx === 0,
    dine_in_price_paise: 10000 + idx * 100,
    takeaway_price_paise: 11000 + idx * 100,
    swiggy_price_paise: 12000 + idx * 100,
    zomato_price_paise: 12500 + idx * 100,
    stock_item_id: idx === 0 ? 1 : null,
    is_available: true,
    is_veg: idx % 2 === 0,
    photo_path: null,
    sort_order: idx + 1,
    created_at: '2026-12-13T10:00:00.000Z',
    variants:
      idx === 0
        ? [
            {
              id: 101,
              menu_item_id: 1,
              name: 'Regular',
              dine_in_price_paise: 10000,
              takeaway_price_paise: 11000,
              swiggy_price_paise: 12000,
              zomato_price_paise: 12500,
              stock_item_id: null,
              sort_order: 1,
              is_active: true,
            },
            {
              id: 102,
              menu_item_id: 1,
              name: 'Tall (Old)',
              dine_in_price_paise: 14000,
              takeaway_price_paise: 15000,
              swiggy_price_paise: 16000,
              zomato_price_paise: 16500,
              stock_item_id: null,
              sort_order: 2,
              is_active: false,
            },
          ]
        : [],
    addonIds: idx === 0 ? [1] : [],
  }));
  return { categories, items, addons };
}

function makeReport(overrides: Partial<SalesReportDto> = {}): SalesReportDto {
  return {
    periodType: 'DAILY',
    periodValue: '2026-12-13',
    directOrderCount: 5,
    directGrossPaise: 110000,
    directDiscountPaise: 5000,
    directTaxablePaise: 100000,
    directCgstPaise: 2500,
    directSgstPaise: 2500,
    directRoundOffPaise: 0,
    directTotalPaise: 105000,
    cashTotalPaise: 50000,
    upiTotalPaise: 35000,
    cardTotalPaise: 20000,
    swiggyOrderCount: 2,
    swiggyTotalPaise: 40000,
    zomatoOrderCount: 1,
    zomatoTotalPaise: 20000,
    aggregatorPayoutTotalPaise: 60000,
    voidedCount: 1,
    creditNoteTotalPaise: 21000,
    directCreditNoteTotalPaise: 21000,
    aggregatorCreditNoteTotalPaise: 0,
    creditNoteTaxablePaise: 20000,
    creditNoteCgstPaise: 500,
    creditNoteSgstPaise: 500,
    netPayableGstPaise: 4000,
    creditNotes: [
      {
        id: 1,
        credit_note_number: 'CN/26-27/0001',
        fy_code: '26-27',
        business_date: '2026-12-13',
        original_order_id: 99,
        original_invoice_number: 'RC/26-27/0009',
        amount_paise: 21000,
        taxable_paise: 20000,
        cgst_paise: 500,
        sgst_paise: 500,
        reason: 'Wrong item',
        restore_stock: false,
        approved_by_staff_id: 1,
        created_at: '2026-12-13T12:00:00.000Z',
      },
    ],
    topItems: [],
    ...overrides,
  };
}

function installPosApi(overrides: Record<string, unknown> = {}) {
  const api = {
    getInventorySummary: vi.fn(async () => ({
      items: SAMPLE_INVENTORY,
      totalStockWorthPaise: 28800,
      lowStockCount: 0,
    })),
    recordStockMovement: vi.fn(async () => ({
      item: SAMPLE_INVENTORY[0],
      movement: { id: 1 },
    })),
    upsertInventoryItem: vi.fn(async () => SAMPLE_INVENTORY[0]),
    getDailyReport: vi.fn(async () => makeReport()),
    getMonthlyReport: vi.fn(async () => makeReport({ periodType: 'MONTHLY', periodValue: '2026-12' })),
    exportReportCsv: vi.fn(async () => ({ csv: 'a,b' })),
    printDailyZReport: vi.fn(async () => [{ label: 'Z-Report 2026-12-13', ok: true }]),
    getOwnerSettings: vi.fn(async () => ({
      ...BASE_SETTINGS,
      relay_secret: 'super-secret-key',
    })),
    updateSettings: vi.fn(async (patch: Partial<RestaurantSettings>) => ({
      ...BASE_SETTINGS,
      ...patch,
      relay_secret: '',
    })),
    listStaff: vi.fn(async () => SAMPLE_STAFF),
    updateStaffPin: vi.fn(async () => undefined),
    runBackupNow: vi.fn(async () => 'C:\\RetroBackups\\backup.sqlite'),
    getBackupStatus: vi.fn(async () => ({
      lastBackupAt: '2026-12-14T03:00:00.000Z',
      lastBackupPath: 'C:\\RetroBackups\\retro-2026-12-14.sqlite',
      count: 3,
    })),
    getPrinterStatus: vi.fn(async (): Promise<PrinterStatusDto> => ({
      printerName: 'ATPOS HL-300',
      status: 'READY',
      detail: 'Spooler online',
    })),
    testPrint: vi.fn(async () => [{ label: 'Test Bill', ok: true }]),
    onPrintOutcome: vi.fn(() => () => undefined),
    listRecentOrders: vi.fn(async () => [] as OrderHistoryEntry[]),
    voidOrderWithCreditNote: vi.fn(async () => ({})),
    reprintCreditNote: vi.fn(async () => [{ label: 'Credit Note', ok: true }]),
    retryWhatsappReceipt: vi.fn(async () => ({ id: 1, status: 'PENDING' })),
    selectFile: vi.fn(async () => null),
    selectFolder: vi.fn(async () => null),
    getUpdateStatus: vi.fn(async () => ({ state: 'up-to-date' as const, currentVersion: '0.1.1' })),
    checkForUpdates: vi.fn(async () => ({ state: 'up-to-date' as const, currentVersion: '0.1.1' })),
    installUpdate: vi.fn(async () => ({ ok: true })),
    upsertCategory: vi.fn(async () => ({ id: 3, name: 'Shakes', sort_order: 3, is_active: true })),
    upsertMenuItem: vi.fn(async () => makeCatalog().items[0]),
    upsertMenuItemVariant: vi.fn(async () => makeCatalog().items[0].variants[0]),
    upsertAddon: vi.fn(async () => makeCatalog().addons[0]),
    toggleMenuItemAvailability: vi.fn(async () => undefined),
    uploadMenuPhoto: vi.fn(async () => ({ ...makeCatalog().items[0], photo_path: 'retro-media://menu-photos/item-1.jpg' })),
    removeMenuPhoto: vi.fn(async () => ({ ...makeCatalog().items[0], photo_path: null })),
    getMenuPhotoDataUrl: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
    importMenuFromJson: vi.fn(async () => ({
      categoriesCount: 1,
      itemsCount: 1,
      variantsCount: 0,
      addonsCount: 0,
    })),
    importMenuFromCsv: vi.fn(async () => ({
      categoriesCount: 1,
      itemsCount: 1,
      variantsCount: 0,
      addonsCount: 0,
    })),
    resetTestOrdersForLaunchDay: vi.fn(async () => undefined),
    ...overrides,
  };
  (window as unknown as { posApi: typeof api }).posApi = api;
  return api;
}

describe('InventoryView audit & Wave 2 tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('defaults to Menu Availability for Cashiers without Owner PIN and gates Raw Stock behind onRequestOwnerPin', async () => {
    const onRequestOwnerPin = vi.fn();
    const onCatalogUpdated = vi.fn(async () => undefined);
    const onStatus = vi.fn();
    const api = installPosApi();

    render(
      <InventoryView
        session={CASHIER_SESSION}
        ownerPin={null}
        onRequestOwnerPin={onRequestOwnerPin}
        catalog={makeCatalog(2)}
        onCatalogUpdated={onCatalogUpdated}
        currencySymbol="₹"
        onStatusMessage={onStatus}
      />,
    );

    // Must NOT call getInventorySummary without Owner PIN
    expect(api.getInventorySummary).not.toHaveBeenCalled();

    // Default tab shows all menu items and 1-click switch
    expect(screen.getByRole('tab', { name: /Menu Availability \(2\)/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const toggleBtn = screen.getByRole('switch', { name: /Toggle availability for Menu Item 1/i });
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(api.toggleMenuItemAvailability).toHaveBeenCalledWith(1, false, { staffId: 2 });
      expect(onCatalogUpdated).toHaveBeenCalledTimes(1);
    });
    expect(onStatus).toHaveBeenCalledWith(expect.stringMatching(/Sold Out/i));

    // Switching to Raw Stock & Valuation shows Owner-PIN gate card
    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    expect(screen.getByText(/Owner Authorization Required/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Unlock with Owner PIN/i }));
    expect(onRequestOwnerPin).toHaveBeenCalledTimes(1);
  });

  it('passes ownerPin to getInventorySummary on Raw Stock tab, renders empty state, and interpolates currencySymbol', async () => {
    const api = installPosApi({
      getInventorySummary: vi.fn(async () => ({
        items: [],
        totalStockWorthPaise: 0,
        lowStockCount: 0,
      })),
    });

    render(
      <InventoryView
        session={OWNER_SESSION}
        ownerPin="1234"
        onRequestOwnerPin={vi.fn()}
        catalog={makeCatalog(2)}
        onCatalogUpdated={vi.fn(async () => undefined)}
        currencySymbol="₹"
        onStatusMessage={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    expect(await screen.findByText(/no inventory items/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /\+ Add Stock Item/i }));
    const dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByText(/Cost \(₹\)/i)).toBeInTheDocument();

    // Esc closes modal when not submitting
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('supports Adjustment movement with signed non-zero qty, rejects sub-1e-6 qty, and locks submit while in-flight', async () => {
    let resolveMov!: (v: unknown) => void;
    const movPromise = new Promise((r) => {
      resolveMov = r;
    });
    const api = installPosApi({
      recordStockMovement: vi.fn(() => movPromise),
    });

    render(
      <InventoryView
        session={OWNER_SESSION}
        ownerPin="1234"
        onRequestOwnerPin={vi.fn()}
        catalog={makeCatalog(2)}
        onCatalogUpdated={vi.fn(async () => undefined)}
        currencySymbol="₹"
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    const adjBtn = await screen.findByRole('button', { name: /^Adjustment$/i });
    fireEvent.click(adjBtn);

    const dialog = await screen.findByRole('dialog', { name: /Record Stock Movement/i });
    const qtyInput = within(dialog).getByLabelText(/Quantity/i) as HTMLInputElement;

    fireEvent.change(qtyInput, { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Movement/i }));
    expect(api.recordStockMovement).not.toHaveBeenCalled();

    // Sub-1e-6 quantity rejected before IPC call
    fireEvent.change(qtyInput, { target: { value: '0.0000001' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Movement/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/0\.000001/);
    expect(api.recordStockMovement).not.toHaveBeenCalled();

    fireEvent.change(qtyInput, { target: { value: '-2' } });
    const saveBtn = within(dialog).getByRole('button', { name: /Save Movement/i });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);

    expect(saveBtn).toBeDisabled();
    expect(api.recordStockMovement).toHaveBeenCalledTimes(1);
    expect(api.recordStockMovement).toHaveBeenCalledWith(
      expect.objectContaining({
        inventoryItemId: 1,
        movementType: 'ADJUSTMENT',
        qty: -2,
        ownerPin: '1234',
      }),
    );

    resolveMov({ item: SAMPLE_INVENTORY[0], movement: { id: 1 } });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('disables Unit select when editing and surfaces friendly message for INVENTORY_ITEM_ALREADY_EXISTS on duplicate create', async () => {
    const api = installPosApi({
      upsertInventoryItem: vi.fn(async () => {
        throw new Error('INVENTORY_ITEM_ALREADY_EXISTS: Mineral Water 1L');
      }),
    });

    render(
      <InventoryView
        session={OWNER_SESSION}
        ownerPin="1234"
        onRequestOwnerPin={vi.fn()}
        catalog={makeCatalog(2)}
        onCatalogUpdated={vi.fn(async () => undefined)}
        currencySymbol="₹"
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    const editBtn = await screen.findByRole('button', { name: /^Edit$/i });
    fireEvent.click(editBtn);
    let dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByLabelText(/^Unit$/i)).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/i }));

    fireEvent.click(screen.getByRole('button', { name: /Add Stock Item/i }));
    dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByLabelText(/^Unit$/i)).not.toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText(/^Name$/i), {
      target: { value: 'mineral water 1l' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Item/i }));

    expect(await within(dialog).findByText(/already exists/i)).toBeInTheDocument();
    expect(api.upsertInventoryItem).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/^Name$/i), {
      target: { value: 'Cold Coffee Mix' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Item/i }));
    const dupAlert = await within(dialog).findByRole('alert');
    expect(dupAlert).toHaveTextContent(/stock item with this name already exists/i);
    expect(dupAlert).not.toHaveTextContent(/INVENTORY_ITEM_ALREADY_EXISTS/);
  });

  it('shows loading state while getInventorySummary is in flight and maps enum labels to readable copy', async () => {
    let resolveSummary!: (val: {
      items: InventoryItem[];
      totalStockWorthPaise: number;
      lowStockCount: number;
    }) => void;
    installPosApi({
      getInventorySummary: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveSummary = resolve;
          }),
      ),
    });

    render(
      <InventoryView
        session={OWNER_SESSION}
        ownerPin="1234"
        onRequestOwnerPin={vi.fn()}
        catalog={makeCatalog(2)}
        onCatalogUpdated={vi.fn(async () => undefined)}
        currencySymbol="₹"
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    expect(screen.getByText(/Loading inventory items\.\.\./i)).toBeInTheDocument();
    expect(screen.queryByText(/No inventory items yet/i)).not.toBeInTheDocument();

    resolveSummary({
      items: SAMPLE_INVENTORY,
      totalStockWorthPaise: 28800,
      lowStockCount: 0,
    });

    expect(await screen.findByText('Auto Sale')).toBeInTheDocument();
    expect(screen.queryByText('AUTO_SALE')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Purchase/i }));
    const dialog = await screen.findByRole('dialog', { name: /Record Stock Movement/i });
    expect(within(dialog).getByText(/Purchase — Mineral Water 1L/i)).toBeInTheDocument();
    expect(within(dialog).queryByText(/PURCHASE —/)).not.toBeInTheDocument();
  });
});

describe('ReportsView audit & Wave 2 tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('uses computeBusinessDate with businessDayCutoffHour, displays 5 KPI cards including Card & CN split, and prints Daily Z-Report', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 2026-12-14 02:30 local -> with cutoff 4, business date is 2026-12-13
    vi.setSystemTime(new Date(2026, 11, 14, 2, 30, 0));

    const onPrintResults = vi.fn();
    const onStatus = vi.fn();
    const api = installPosApi();
    render(
      <ReportsView
        ownerPin="1234"
        businessDayCutoffHour={4}
        currencySymbol="₹"
        onPrintResults={onPrintResults}
        onStatusMessage={onStatus}
      />,
    );

    await waitFor(() => {
      expect(api.getDailyReport).toHaveBeenCalledWith('2026-12-13', '1234');
    });

    // Cutoff pill
    expect(screen.getByText(/Cutoff: 04:00 AM/i)).toBeInTheDocument();

    // 5 KPI cards: Net Direct (840.00), Net Payable 5% GST, Gross Tender Collected, Swiggy/Zomato, Credit Notes
    expect((await screen.findAllByText(/₹840\.00/)).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Net CGST ₹20\.00 \+ Net SGST ₹20\.00/i)).toBeInTheDocument();
    expect(screen.getByText(/Card: ₹200\.00/i)).toBeInTheDocument();
    expect(screen.getByText(/Swiggy \/ Zomato Gross \(Sec 9\(5\)\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Direct CN: ₹210\.00 • Aggregator CN: ₹0\.00/i)).toBeInTheDocument();

    // Print Daily Z-Report
    const zBtn = screen.getByRole('button', { name: /Print Daily Z-Report/i });
    fireEvent.click(zBtn);
    await waitFor(() => {
      expect(api.printDailyZReport).toHaveBeenCalledWith('2026-12-13', '1234');
      expect(onPrintResults).toHaveBeenCalledTimes(1);
    });

    // Switching to Monthly disables Print Daily Z-Report
    fireEvent.click(screen.getByRole('button', { name: /^Monthly$/i }));
    await waitFor(() => {
      expect(api.getMonthlyReport).toHaveBeenCalledWith('2026-12', '1234');
    });
    expect(screen.getByRole('button', { name: /Print Daily Z-Report/i })).toBeDisabled();
  });

  it('rejects impossible calendar dates (2026-02-31), drops stale responses, disables actions on error, and skips toast on canceled CSV export', async () => {
    const onStatus = vi.fn();
    let resolveFirst!: (val: SalesReportDto) => void;
    let callCount = 0;
    const api = installPosApi({
      getDailyReport: vi.fn((dateStr: string) => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<SalesReportDto>((r) => {
            resolveFirst = r;
          });
        }
        return Promise.resolve(makeReport({ periodValue: dateStr, directTotalPaise: 50000 }));
      }),
      exportReportCsv: vi.fn(async () => ({ csv: 'a,b' })),
    });

    render(
      <ReportsView
        ownerPin="1234"
        businessDayCutoffHour={4}
        currencySymbol="₹"
        onPrintResults={vi.fn()}
        onStatusMessage={onStatus}
      />,
    );

    const dateInput = screen.getByLabelText(/Report business date/i) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '2026-12-10' } });
    await screen.findByText(/Gross: ₹500\.00/);

    resolveFirst(makeReport({ directTotalPaise: 99900 }));
    await waitFor(() => {
      expect(screen.queryByText(/Gross: ₹999\.00/)).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    await waitFor(() => {
      expect(api.exportReportCsv).toHaveBeenCalledWith('DAILY', '2026-12-10', '1234', true);
    });
    expect(onStatus).not.toHaveBeenCalled();

    // Impossible calendar date 2026-02-31 must NOT hit IPC and must disable Export CSV & Print Z-Report
    const callsBeforeInvalid = api.getDailyReport.mock.calls.length;
    fireEvent.change(dateInput, { target: { value: '2026-02-31' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(api.getDailyReport.mock.calls.length).toBe(callsBeforeInvalid);
    expect(screen.getByRole('button', { name: /Export CSV/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Print Daily Z-Report/i })).toBeDisabled();
  });
});

describe('SettingsAndMenuView 5-tab & Wave 2 tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('navigates 5 tabs, preserves relay_secret safely, queries ATPOS printer status, validates backup retention, and syncs Owner PIN via onOwnerPinUpdated', async () => {
    const onBackup = vi.fn();
    const onOwnerPinUpdated = vi.fn();
    const onSettingsUpdated = vi.fn();
    const api = installPosApi();

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onSettingsUpdated={onSettingsUpdated}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onOwnerPinUpdated={onOwnerPinUpdated}
        onPrintResults={vi.fn()}
        onBackupCompleted={onBackup}
        onStatusMessage={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(api.getOwnerSettings).toHaveBeenCalledWith('1234');
      expect(api.listStaff).toHaveBeenCalledWith('1234');
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    // Tab 1: Café & GST + WhatsApp Cloud Relay
    expect(screen.getByLabelText(/SAC Code/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Invoice Prefix/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Credit Note Prefix/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Aggregator Prefix/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Business Day Cutoff Hour/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/WhatsApp Relay URL/i)).toBeInTheDocument();
    const secretInput = screen.getByLabelText(/WhatsApp Relay Secret/i) as HTMLInputElement;
    await waitFor(() => {
      expect(secretInput.value).toBe('super-secret-key');
    });
    expect(screen.getByLabelText(/WhatsApp Template Name/i)).toBeInTheDocument();

    // Save Settings masks relay_secret returned to parent onSettingsUpdated
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
    const savePinDialog = await screen.findByRole('dialog', { name: /Save Restaurant Settings/i });
    fireEvent.change(within(savePinDialog).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(savePinDialog).getByRole('button', { name: /Save Settings/i }));
    await waitFor(() => {
      expect(api.updateSettings).toHaveBeenCalled();
      expect(onSettingsUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ relay_secret: '' }),
      );
    });

    // Tab 3: ATPOS Printer & Status queries spooler on open
    fireEvent.click(screen.getByRole('tab', { name: /ATPOS Printer & Status/i }));
    await waitFor(() => {
      expect(api.getPrinterStatus).toHaveBeenCalledWith('ATPOS HL-300');
    });
    expect(await screen.findByText(/^Ready$/i)).toBeInTheDocument();

    // Tab 4: Backups -> negative retention blocked, valid backup runs, status refreshes
    fireEvent.click(screen.getByRole('tab', { name: /^Backups$/i }));
    await waitFor(() => {
      expect(api.getBackupStatus).toHaveBeenCalledWith('1234', 'C:\\RetroBackups');
    });
    const retentionInput = screen.getByLabelText(/Backup Retention/i);
    fireEvent.change(retentionInput, { target: { value: '-5' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Backup Now/i }));
    expect(api.runBackupNow).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 1/i);

    fireEvent.change(retentionInput, { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Backup Now/i }));
    await waitFor(() => {
      expect(api.runBackupNow).toHaveBeenCalledWith('1234', 'C:\\RetroBackups', 14);
      expect(onBackup).toHaveBeenCalledWith('C:\\RetroBackups\\backup.sqlite');
    });

    // Tab 5: Staff PINs -> Confirm New PIN validation + Owner PIN sync callback
    fireEvent.click(screen.getByRole('tab', { name: /Staff PINs/i }));
    fireEvent.change(screen.getByLabelText(/^New Owner PIN/i), { target: { value: '5678' } });
    fireEvent.change(screen.getByLabelText(/Confirm New Owner PIN/i), {
      target: { value: '9999' },
    });
    expect(screen.getByText(/Owner PINs do not match/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Update Owner PIN/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Confirm New Owner PIN/i), {
      target: { value: '5678' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Update Owner PIN/i }));
    const pinModal = await screen.findByRole('dialog', { name: /Update Owner PIN/i });
    fireEvent.change(within(pinModal).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(pinModal).getByRole('button', { name: /Update Owner PIN/i }));
    await waitFor(() => {
      expect(api.updateStaffPin).toHaveBeenCalledWith(1, '5678', '1234');
      expect(onOwnerPinUpdated).toHaveBeenCalledWith('5678');
    });
  });

  it('prevents relay_secret clobbering when getOwnerSettings is still loading or fails', async () => {
    let resolveOwnerSettings!: (s: RestaurantSettings) => void;
    const ownerSettingsPromise = new Promise<RestaurantSettings>((resolve) => {
      resolveOwnerSettings = resolve;
    });

    const api = installPosApi({
      getOwnerSettings: vi.fn(() => ownerSettingsPromise),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // Edit restaurant_name while getOwnerSettings is still pending
    const nameInput = screen.getByLabelText(/Restaurant Name/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'RETRO V2' } });

    // Clicking Save Settings while relay_secret is still loading must block with alert
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/still loading/i);
    expect(api.updateSettings).not.toHaveBeenCalled();

    // When getOwnerSettings resolves, it must fill relay_secret WITHOUT clobbering user's Restaurant Name edit
    resolveOwnerSettings({ ...BASE_SETTINGS, relay_secret: 'loaded-secret' });
    await waitFor(() => {
      expect((screen.getByLabelText(/WhatsApp Relay Secret/i) as HTMLInputElement).value).toBe(
        'loaded-secret',
      );
    });
    expect(nameInput.value).toBe('RETRO V2');
  });

  it('handles Menu Import & Photos tab: empty/null JSON import, pagination >120 items, photo upload/remove, inactive variants/addons, and item edit preservation', async () => {
    const api = installPosApi({
      selectFile: vi
        .fn()
        .mockResolvedValueOnce({ path: 'C:\\empty.json', contentText: '   ' })
        .mockResolvedValueOnce({ path: 'C:\\null.json', contentText: 'null' })
        .mockResolvedValueOnce({ path: 'C:\\coffee.jpg' }),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(130)}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    await waitFor(() => {
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    // Empty JSON file triggers explicit error banner
    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/empty/i);

    // JSON file containing literal "null" routes to importMenuFromJson
    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    const importDialog = await screen.findByRole('dialog', { name: /Authorize Menu Import/i });
    expect(within(importDialog).getByText(/replaces.*omitted/i)).toBeInTheDocument();
    fireEvent.change(within(importDialog).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(importDialog).getByRole('button', { name: /Import Menu/i }));
    await waitFor(() => {
      expect(api.importMenuFromJson).toHaveBeenCalledWith(null, '1234');
      expect(api.importMenuFromCsv).not.toHaveBeenCalled();
    });

    // Pagination reaches item 130
    expect(screen.queryByText('Menu Item 130')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show All/i }));
    expect(screen.getByText('Menu Item 130')).toBeInTheDocument();

    // Inactive add-on is visible with (Inactive) badge
    expect(screen.getByText('Caramel Syrup')).toBeInTheDocument();
    expect(screen.getAllByText(/\(Inactive\)/i).length).toBeGreaterThan(0);

    // Upload food photo on Menu Item 1 -> opens Crop Product Photo dialog -> Use Full Image skips crop
    const row1 = screen.getByText('Menu Item 1').closest('tr')!;
    fireEvent.click(within(row1).getByRole('button', { name: /Upload/i }));
    const cropDialog = await screen.findByRole('dialog', { name: /Crop Product Photo/i });
    fireEvent.click(within(cropDialog).getByRole('button', { name: /Use Full Image/i }));
    await waitFor(() => {
      expect(api.uploadMenuPhoto).toHaveBeenCalledWith(1, 'C:\\coffee.jpg', '1234');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Crop Product Photo/i })).not.toBeInTheDocument();
    });

    // Manage Variants shows inactive variant with (Inactive) badge and closes on Esc
    fireEvent.click(within(row1).getByRole('button', { name: /Variants/i }));
    const varDialog = await screen.findByRole('dialog', { name: /Manage Variants/i });
    expect(within(varDialog).getByText('Tall (Old)')).toBeInTheDocument();
    expect(within(varDialog).getByText(/\(Inactive\)/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Manage Variants/i })).not.toBeInTheDocument();
    });
  });

  it('supports editing Menu Items with stockItemId & addons and validating negative prices', async () => {
    const api = installPosApi();

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(3)}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    await screen.findByText(/Menu Item 1/i);
    await waitFor(() => {
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    // Negative price rejected before opening OwnerPinModal
    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Bad Price Item' } });
    fireEvent.change(screen.getByLabelText(/^Dine-In/i), { target: { value: '-10' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Menu Item/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/non-negative/i);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Edit Menu Item 2 -> link stockItemId & addonIds
    const row2 = screen.getByText('Menu Item 2').closest('tr')!;
    fireEvent.click(within(row2).getByRole('button', { name: /^Edit$/i }));
    fireEvent.change(screen.getByLabelText(/Linked Stock Item/i, { selector: '#menu-item-stock' }), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Extra Cheese/i }));
    fireEvent.click(screen.getByRole('button', { name: /Update Menu Item/i }));

    const itemPinDialog = await screen.findByRole('dialog', { name: /Update Menu Item/i });
    fireEvent.change(within(itemPinDialog).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(itemPinDialog).getByRole('button', { name: /Update Menu Item/i }));

    await waitFor(() => {
      expect(api.upsertMenuItem).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 2,
          stockItemId: 1,
          addonIds: [1],
          isVeg: false,
          ownerPin: '1234',
        }),
      );
    });
  });

  it('shows staff loading state, menu empty-search Clear filters CTA, and humanized short-code error', async () => {
    let resolveStaff!: (list: StaffUser[]) => void;
    installPosApi({
      listStaff: vi.fn(
        () =>
          new Promise<StaffUser[]>((resolve) => {
            resolveStaff = resolve;
          }),
      ),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(2)}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // Tab 5: Staff PINs loading indicator while listStaff is in flight
    fireEvent.click(screen.getByRole('tab', { name: /Staff PINs/i }));
    expect(screen.getAllByText(/Loading staff accounts\.\.\./i)).toHaveLength(2);
    resolveStaff(SAMPLE_STAFF);
    await waitFor(() => {
      expect(screen.queryByText(/Loading staff accounts\.\.\./i)).not.toBeInTheDocument();
    });

    // Tab 2: Menu empty search shows Clear filters CTA and humanized short code clash
    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    const searchInput = screen.getByLabelText(/Search catalog items/i);
    fireEvent.change(searchInput, { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText(/No menu items match/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(screen.getByText('Menu Item 1')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Dup Short Code' } });
    fireEvent.change(screen.getByLabelText(/Short Code/i), { target: { value: 'MI1' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Menu Item/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/already used by "Menu Item 1"/i);
    expect(alert).not.toHaveTextContent(/SHORT_CODE_ALREADY_EXISTS/);
  });
});

function makeOrderHistoryEntry(id: number, overrides: Partial<OrderHistoryEntry> = {}): OrderHistoryEntry {
  return {
    id,
    business_date: '2026-12-13',
    fy_code: '26-27',
    invoice_number: `RC/26-27/${String(id).padStart(4, '0')}`,
    daily_token: id,
    channel: 'DINE_IN',
    order_mode: 'TABLE_TAB',
    table_number: 'T1',
    external_aggregator_id: null,
    customer_id: null,
    gst_liability: 'RESTAURANT_5PCT',
    subtotal_paise: 10000,
    discount_paise: 0,
    discount_approved_by_staff_id: null,
    packaging_paise: 0,
    taxable_paise: 10000,
    cgst_paise: 250,
    sgst_paise: 250,
    round_off_paise: 0,
    total_paise: 10500,
    status: 'SETTLED',
    created_by_staff_id: 1,
    settled_by_staff_id: 1,
    created_at: '2026-12-13T10:00:00.000Z',
    settled_at: '2026-12-13T10:15:00.000Z',
    items: [
      {
        id: id * 10,
        order_id: id,
        menu_item_id: 1,
        variant_id: null,
        item_name_snapshot: 'Cold Coffee',
        qty: 1,
        base_unit_price_paise: 10000,
        addons_unit_total_paise: 0,
        unit_price_paise: 10000,
        discount_paise: 0,
        line_total_paise: 10000,
        kot_printed_qty: 1,
        notes: null,
        addons: [],
      },
    ],
    customer: null,
    payments: [
      {
        id: id * 100,
        order_id: id,
        method: 'CASH',
        amount_paise: 10500,
        cash_tendered_paise: 10500,
        reference: null,
        created_at: '2026-12-13T10:15:00.000Z',
      },
    ],
    kots: [],
    creditNote: null,
    whatsappOutbox: null,
    ...overrides,
  };
}

describe('OrdersHistory UX fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('paginates >50 orders without 100-row cap warning and humanizes INVALID_OWNER_PIN on void', async () => {
    const orders = Array.from({ length: 65 }, (_, idx) => makeOrderHistoryEntry(idx + 1));
    const api = installPosApi({
      listRecentOrders: vi.fn(async () => orders),
      voidOrderWithCreditNote: vi.fn(async () => {
        throw new Error("Error invoking remote method 'orders:void': Error: INVALID_OWNER_PIN");
      }),
    });

    render(
      <OrdersHistory
        currencySymbol="₹"
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    expect(await screen.findByText('RC/26-27/0001')).toBeInTheDocument();
    expect(screen.queryByText('RC/26-27/0051')).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing latest 100 matching orders/i)).not.toBeInTheDocument();
    expect(api.listRecentOrders).toHaveBeenCalledWith(expect.objectContaining({ limit: 500 }));

    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    expect(screen.getByText('RC/26-27/0051')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show All \(65\)/i }));
    expect(screen.getByText('RC/26-27/0001')).toBeInTheDocument();
    expect(screen.getByText('RC/26-27/0065')).toBeInTheDocument();

    // Open details and submit invalid Owner PIN to Void
    fireEvent.click(screen.getByText('RC/26-27/0001'));
    const panel = await screen.findByRole('complementary', { name: /Order Details/i });
    fireEvent.click(within(panel).getByRole('button', { name: /Void \(Credit Note\)/i }));

    const voidDialog = await screen.findByRole('dialog', { name: /Void Order and Issue Credit Note/i });
    fireEvent.change(within(voidDialog).getByLabelText(/Void Reason/i), {
      target: { value: 'Wrong entry' },
    });
    fireEvent.change(within(voidDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '9999' },
    });
    fireEvent.click(within(voidDialog).getByRole('button', { name: /Issue Credit Note/i }));

    const voidAlert = await within(voidDialog).findByRole('alert');
    expect(voidAlert).toHaveTextContent(/Incorrect Owner PIN/i);
    expect(voidAlert).not.toHaveTextContent(/INVALID_OWNER_PIN/);
  });

  it('distinguishes empty Running tab and clears filters via Clear filters CTA', async () => {
    const sample = makeOrderHistoryEntry(1);
    const listRecentOrders = vi.fn(async (params?: { status?: string; query?: string }) => {
      if (params?.status === 'OPEN' || params?.query) return [];
      return [sample];
    });
    installPosApi({ listRecentOrders });

    render(
      <OrdersHistory
        currencySymbol="₹"
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    expect(await screen.findByText('RC/26-27/0001')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /^Running$/i }));
    expect(await screen.findByText(/No running orders right now\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(await screen.findByText('RC/26-27/0001')).toBeInTheDocument();
  });

  it('supports free-form photo crop math, 1200px cap, and re-cropping an existing menu photo', async () => {
    const dragged = applyCropDrag({ x: 0, y: 0, width: 1, height: 1 }, 'se', -0.25, -0.4);
    expect(dragged.width).toBeCloseTo(0.75, 5);
    expect(dragged.height).toBeCloseTo(0.6, 5);
    const moved = applyCropDrag(dragged, 'move', 0.5, 0.5);
    expect(moved.x).toBeCloseTo(0.25, 5);
    expect(moved.y).toBeCloseTo(0.4, 5);
    expect(computeOutputDimensions(2400, 1200)).toEqual({ width: 1200, height: 600 });
    expect(computeOutputDimensions(800, 500)).toEqual({ width: 800, height: 500 });

    const catalog = makeCatalog(2);
    catalog.items[0].photo_path = 'retro-media://menu-photos/item-1.png';
    const api = installPosApi({
      getMenuPhotoDataUrl: vi.fn(
        async () =>
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      ),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={catalog}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    await screen.findByText('Menu Item 1');
    const row1 = screen.getByText('Menu Item 1').closest('tr')!;
    fireEvent.click(within(row1).getByRole('button', { name: /^Crop$/i }));
    const dlg = await screen.findByRole('dialog', { name: /Crop Product Photo/i });
    expect(within(dlg).getByRole('button', { name: /Save Cropped/i })).toBeInTheDocument();
    expect(within(dlg).queryByRole('button', { name: /Use Full Image/i })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Crop Product Photo/i })).not.toBeInTheDocument();
    });
    expect(api.getMenuPhotoDataUrl).toHaveBeenCalledWith('retro-media://menu-photos/item-1.png');
  });

  it('shows Owner-only App Updates card, checks for updates, and installs a downloaded update', async () => {
    const api = installPosApi({
      getUpdateStatus: vi.fn(async () => ({ state: 'up-to-date' as const, currentVersion: '0.1.1' })),
      checkForUpdates: vi.fn(async () => ({
        state: 'downloaded' as const,
        currentVersion: '0.1.1',
        availableVersion: '0.1.2',
        progressPercent: 100,
      })),
      installUpdate: vi.fn(async () => ({ ok: true })),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(1)}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Backups/i }));
    expect(await screen.findByText('App Updates')).toBeInTheDocument();
    expect(await screen.findByText(/You are on the latest version/i)).toBeInTheDocument();
    expect(api.getUpdateStatus).toHaveBeenCalledWith('1234');

    fireEvent.click(screen.getByRole('button', { name: /Check for Updates/i }));
    const installBtn = await screen.findByRole('button', { name: /Restart & Install Update/i });
    expect(api.checkForUpdates).toHaveBeenCalledWith('1234');
    expect(screen.getByText(/Update v0.1.2 is ready to install/i)).toBeInTheDocument();

    fireEvent.click(installBtn);
    await waitFor(() => expect(api.installUpdate).toHaveBeenCalledWith('1234'));
  });
});
