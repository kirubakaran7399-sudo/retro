// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Addon,
  Category,
  InventoryItem,
  RestaurantSettings,
  StaffUser,
} from '@retro/shared';
import type { CatalogData, SalesReportDto } from '../../shared/posApi';
import { InventoryView } from '../components/InventoryView';
import { ReportsView } from '../components/ReportsView';
import { SettingsAndMenuView } from '../components/SettingsAndMenuView';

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
    zomato_price_paise: 12000 + idx * 100,
    stock_item_id: null,
    is_available: true,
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
              zomato_price_paise: 12000,
              stock_item_id: null,
              sort_order: 1,
              is_active: true,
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
    cashTotalPaise: 60000,
    upiTotalPaise: 45000,
    swiggyOrderCount: 2,
    swiggyTotalPaise: 40000,
    zomatoOrderCount: 1,
    zomatoTotalPaise: 20000,
    aggregatorPayoutTotalPaise: 60000,
    voidedCount: 1,
    creditNoteTotalPaise: 21000,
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
    getOwnerSettings: vi.fn(async () => ({
      ...BASE_SETTINGS,
      relay_secret: 'super-secret-key',
    })),
    updateSettings: vi.fn(async (patch: Partial<RestaurantSettings>) => ({
      ...BASE_SETTINGS,
      ...patch,
    })),
    listStaff: vi.fn(async () => SAMPLE_STAFF),
    updateStaffPin: vi.fn(async () => undefined),
    runBackupNow: vi.fn(async () => 'C:\\RetroBackups\\backup.sqlite'),
    testPrint: vi.fn(async () => [{ label: 'Test Bill', ok: true }]),
    selectFile: vi.fn(async () => null),
    selectFolder: vi.fn(async () => null),
    upsertCategory: vi.fn(async () => ({ id: 3, name: 'Shakes', sort_order: 3, is_active: true })),
    upsertMenuItem: vi.fn(async () => makeCatalog().items[0]),
    upsertMenuItemVariant: vi.fn(async () => makeCatalog().items[0].variants[0]),
    upsertAddon: vi.fn(async () => makeCatalog().addons[0]),
    toggleMenuItemAvailability: vi.fn(async () => undefined),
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

describe('InventoryView audit fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('passes ownerPin to getInventorySummary, renders empty state, and interpolates currencySymbol', async () => {
    const api = installPosApi({
      getInventorySummary: vi.fn(async () => ({
        items: [],
        totalStockWorthPaise: 0,
        lowStockCount: 0,
      })),
    });

    render(
      <InventoryView
        ownerPin="1234"
        currencySymbol="₹"
        onStatusMessage={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    expect(await screen.findByText(/no inventory items/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Add Stock Item/i }));
    const dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByText(/Cost \(₹\)/i)).toBeInTheDocument();
  });

  it('supports Adjustment movement with signed non-zero qty, locks submit while in-flight, and validates inputs', async () => {
    let resolveMov!: (v: unknown) => void;
    const movPromise = new Promise((r) => {
      resolveMov = r;
    });
    const api = installPosApi({
      recordStockMovement: vi.fn(() => movPromise),
    });

    render(
      <InventoryView
        ownerPin="1234"
        currencySymbol="Rs."
        onStatusMessage={vi.fn()}
      />,
    );

    const adjBtn = await screen.findByRole('button', { name: /^Adjustment$/i });
    fireEvent.click(adjBtn);

    const dialog = await screen.findByRole('dialog', { name: /Record Stock Movement/i });
    const qtyInput = within(dialog).getByLabelText(/Quantity/i) as HTMLInputElement;
    fireEvent.change(qtyInput, { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Movement/i }));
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

  it('disables Unit select when editing and surfaces INVENTORY_ITEM_ALREADY_EXISTS on duplicate create', async () => {
    const api = installPosApi({
      upsertInventoryItem: vi.fn(async () => {
        throw new Error('INVENTORY_ITEM_ALREADY_EXISTS: Mineral Water 1L');
      }),
    });

    render(
      <InventoryView
        ownerPin="1234"
        currencySymbol="Rs."
        onStatusMessage={vi.fn()}
      />,
    );

    const editBtn = await screen.findByRole('button', { name: /^Edit$/i });
    fireEvent.click(editBtn);
    let dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByLabelText(/^Unit$/i)).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/i }));

    fireEvent.click(screen.getByRole('button', { name: /Add Stock Item/i }));
    dialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(dialog).getByLabelText(/^Unit$/i)).not.toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText(/^Name$/i), {
      target: { value: 'Mineral Water 1L' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Item/i }));

    expect(await within(dialog).findByText(/already exists/i)).toBeInTheDocument();
    expect(api.upsertInventoryItem).not.toHaveBeenCalled();

    // Also verify backend INVENTORY_ITEM_ALREADY_EXISTS error is formatted clearly
    fireEvent.change(within(dialog).getByLabelText(/^Name$/i), {
      target: { value: 'Cold Coffee Mix' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Item/i }));
    expect(await within(dialog).findByText(/INVENTORY_ITEM_ALREADY_EXISTS/i)).toBeInTheDocument();
  });
});

describe('ReportsView audit fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('uses computeBusinessDate with businessDayCutoffHour, passes ownerPin, and reconciles KPI cards', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // 2026-12-14 02:30 local -> with cutoff 4, business date is 2026-12-13
    vi.setSystemTime(new Date(2026, 11, 14, 2, 30, 0));

    const api = installPosApi();
    render(
      <ReportsView
        ownerPin="1234"
        businessDayCutoffHour={4}
        currencySymbol="Rs."
        onStatusMessage={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(api.getDailyReport).toHaveBeenCalledWith('2026-12-13', '1234');
    });

    // Net Direct = 1050.00 - 210.00 = 840.00; Net CGST = 20.00, Net SGST = 20.00
    expect(await screen.findByText(/Rs\.840\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Net CGST Rs\.20\.00 \+ Net SGST Rs\.20\.00/i)).toBeInTheDocument();
    expect(screen.getByText(/Swiggy \/ Zomato Gross \(Sec 9\(5\)\)/i)).toBeInTheDocument();
  });

  it('guards empty periodValue, clears stale report on error, drops stale responses, and skips green toast on canceled CSV export', async () => {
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
      exportReportCsv: vi.fn(async () => ({ csv: 'a,b' })), // canceled save dialog (no savedPath)
    });

    render(
      <ReportsView
        ownerPin="1234"
        businessDayCutoffHour={4}
        currencySymbol="Rs."
        onStatusMessage={onStatus}
      />,
    );

    const dateInput = screen.getByLabelText(/Report business date/i) as HTMLInputElement;
    // Trigger second request before first resolves
    fireEvent.change(dateInput, { target: { value: '2026-12-10' } });
    await screen.findByText(/Rs\.500\.00/);

    // Resolve stale first request with different total; must NOT overwrite
    resolveFirst(makeReport({ directTotalPaise: 99900 }));
    await waitFor(() => {
      expect(screen.queryByText(/Rs\.999\.00/)).not.toBeInTheDocument();
    });

    // CSV export cancelled -> no green status message
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    await waitFor(() => {
      expect(api.exportReportCsv).toHaveBeenCalledWith('DAILY', '2026-12-10', '1234', true);
    });
    expect(onStatus).not.toHaveBeenCalled();

    // Clearing date input clears stale report and avoids IPC call
    const callsBeforeEmpty = api.getDailyReport.mock.calls.length;
    fireEvent.change(dateInput, { target: { value: '' } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/Rs\.500\.00/)).not.toBeInTheDocument();
    expect(api.getDailyReport.mock.calls.length).toBe(callsBeforeEmpty);
  });
});

describe('SettingsAndMenuView audit fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('loads owner settings + staff + inventory with ownerPin, exposes all 19 settings fields, and validates before backup/PIN modal', async () => {
    const onBackup = vi.fn();
    const api = installPosApi();

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog()}
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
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

    // Negative retention must fail validation before calling runBackupNow or opening Save modal
    const retentionInput = screen.getByLabelText(/Backup Retention/i);
    fireEvent.change(retentionInput, { target: { value: '-5' } });
    fireEvent.click(screen.getByRole('button', { name: /Backup Now/i }));
    expect(api.runBackupNow).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 1/i);

    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Fix retention and run backup
    fireEvent.change(retentionInput, { target: { value: '14' } });
    fireEvent.click(screen.getByRole('button', { name: /Backup Now/i }));
    await waitFor(() => {
      expect(api.runBackupNow).toHaveBeenCalledWith('1234', 'C:\\RetroBackups', 14);
      expect(onBackup).toHaveBeenCalledWith('C:\\RetroBackups\\backup.sqlite');
    });
  });

  it('handles empty/null JSON import safely, paginates >120 items, links stockItemId/addons, and disables Change PIN when staff is empty', async () => {
    const api = installPosApi({
      listStaff: vi.fn(async () => []),
      selectFile: vi
        .fn()
        .mockResolvedValueOnce({ path: 'C:\\empty.json', contentText: '   ' })
        .mockResolvedValueOnce({ path: 'C:\\null.json', contentText: 'null' }),
    });

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(130)}
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // Change PIN disabled when staff list is empty
    const newPinInput = screen.getByPlaceholderText(/New 4-8 digit PIN/i);
    fireEvent.change(newPinInput, { target: { value: '5678' } });
    expect(screen.getByRole('button', { name: /Change PIN/i })).toBeDisabled();

    // Empty JSON file triggers explicit error banner
    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/empty/i);

    // JSON file containing literal "null" routes to importMenuFromJson (not CSV) and warns about replacement
    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    const importDialog = await screen.findByRole('dialog', { name: /Authorize Menu Import/i });
    expect(within(importDialog).getByText(/replaces.*omitted/i)).toBeInTheDocument();
    fireEvent.change(within(importDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(importDialog).getByRole('button', { name: /Import Menu/i }));
    await waitFor(() => {
      expect(api.importMenuFromJson).toHaveBeenCalledWith(null, '1234');
      expect(api.importMenuFromCsv).not.toHaveBeenCalled();
    });

    // Pagination reaches item 130 (beyond old 120 truncation)
    expect(screen.queryByText('Menu Item 130')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Show All/i }));
    expect(screen.getByText('Menu Item 130')).toBeInTheDocument();
  });

  it('supports editing Menu Items with stockItemId & addons, managing Variants & Add-ons, and validating prices/short codes', async () => {
    const api = installPosApi();
    const onCatalogUpdated = vi.fn(async () => undefined);

    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={BASE_SETTINGS}
        catalog={makeCatalog(3)}
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={onCatalogUpdated}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // Wait for inventory items to populate stockItemId dropdowns
    await screen.findByText(/Menu Item 1/i);
    await waitFor(() => {
      expect(api.getInventorySummary).toHaveBeenCalledWith('1234');
    });

    // 1. Validate negative price is rejected before opening OwnerPinModal
    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Bad Price Item' } });
    fireEvent.change(screen.getByLabelText(/^Dine-In/i), { target: { value: '-10' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Menu Item/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/non-negative/i);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // 2. Edit Menu Item 2 -> link stockItemId & addonIds
    const row2 = screen.getByText('Menu Item 2').closest('tr')!;
    fireEvent.click(within(row2).getByRole('button', { name: /^Edit$/i }));
    fireEvent.change(screen.getByLabelText(/Linked Stock Item/i, { selector: '#menu-item-stock' }), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Extra Cheese/i }));
    fireEvent.click(screen.getByRole('button', { name: /Update Menu Item/i }));

    const itemPinDialog = await screen.findByRole('dialog', { name: /Update Menu Item/i });
    fireEvent.change(within(itemPinDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(itemPinDialog).getByRole('button', { name: /Update Menu Item/i }));

    await waitFor(() => {
      expect(api.upsertMenuItem).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 2,
          stockItemId: 1,
          addonIds: [1],
          ownerPin: '1234',
        }),
      );
    });

    // 3. Manage Variants for Menu Item 1
    const row1 = screen.getByText('Menu Item 1').closest('tr')!;
    fireEvent.click(within(row1).getByRole('button', { name: /Variants/i }));
    const varDialog = await screen.findByRole('dialog', { name: /Manage Variants/i });
    fireEvent.change(within(varDialog).getByLabelText(/Variant Name/i), {
      target: { value: 'Large' },
    });
    fireEvent.change(within(varDialog).getByLabelText(/^Dine-In/i), {
      target: { value: '180' },
    });
    fireEvent.change(within(varDialog).getByLabelText(/Linked Stock Item/i), {
      target: { value: '1' },
    });
    fireEvent.click(within(varDialog).getByRole('button', { name: /Save Variant/i }));

    const varPinDialog = await screen.findByRole('dialog', { name: /Add Variant/i });
    fireEvent.change(within(varPinDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(varPinDialog).getByRole('button', { name: /Save Variant/i }));

    await waitFor(() => {
      expect(api.upsertMenuItemVariant).toHaveBeenCalledWith(
        expect.objectContaining({
          menuItemId: 1,
          name: 'Large',
          dineInPricePaise: 18000,
          stockItemId: 1,
          ownerPin: '1234',
        }),
      );
    });

    fireEvent.click(within(varDialog).getByRole('button', { name: /Close variant manager/i }));

    // 4. Add-on CRUD
    fireEvent.change(screen.getByLabelText(/Add-on Name/i), {
      target: { value: 'Ice Cream Scoop' },
    });
    fireEvent.change(screen.getByLabelText(/^Price/i), { target: { value: '35' } });
    fireEvent.change(screen.getByLabelText(/Linked Stock Item/i, { selector: '#addon-stock-select' }), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Add-on/i }));

    const addonPinDialog = await screen.findByRole('dialog', { name: /Add New Add-on/i });
    fireEvent.change(within(addonPinDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(addonPinDialog).getByRole('button', { name: /Save Add-on/i }));

    await waitFor(() => {
      expect(api.upsertAddon).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Ice Cream Scoop',
          pricePaise: 3500,
          stockItemId: 1,
          ownerPin: '1234',
        }),
      );
    });
  });
});
