// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InventoryItem, RestaurantSettings } from '@retro/shared';
import type { CatalogData, OrderHistoryEntry, PosApi } from '../../shared/posApi';
import { CheckoutModal } from '../components/CheckoutModal';
import { InventoryView } from '../components/InventoryView';
import { OrdersHistory } from '../components/OrdersHistory';
import { PinLock } from '../components/PinLock';
import { PosBilling } from '../components/PosBilling';
import { ReportsView } from '../components/ReportsView';
import { SettingsAndMenuView } from '../components/SettingsAndMenuView';

afterEach(() => {
  cleanup();
  delete (window as unknown as { posApi?: unknown }).posApi;
});

const SETTINGS: RestaurantSettings = {
  restaurant_name: 'THE RETRO CAFETERIA',
  address: 'Shop 12',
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

function makeCatalog(): CatalogData {
  return {
    categories: [{ id: 1, name: 'Beverages', sort_order: 1, is_active: true }],
    addons: [
      { id: 1, name: 'Extra Shot', price_paise: 3000, stock_item_id: null, is_global: false, is_active: true, sort_order: 1 },
      { id: 2, name: 'Old Syrup', price_paise: 2000, stock_item_id: null, is_global: false, is_active: false, sort_order: 2 },
    ],
    items: [
      {
        id: 1,
        category_id: 1,
        name: 'Cold Coffee',
        short_code: 'CC',
        has_variants: true,
        dine_in_price_paise: 0,
        takeaway_price_paise: 0,
        swiggy_price_paise: 0,
        zomato_price_paise: 0,
        stock_item_id: 1,
        is_available: true,
        is_veg: true,
        photo_path: null,
        sort_order: 1,
        created_at: '2026-12-13T10:00:00.000Z',
        variants: [
          {
            id: 11,
            menu_item_id: 1,
            name: 'Regular',
            dine_in_price_paise: 12000,
            takeaway_price_paise: 13000,
            swiggy_price_paise: 15000,
            zomato_price_paise: 15000,
            stock_item_id: null,
            sort_order: 1,
            is_active: true,
          },
          {
            id: 12,
            menu_item_id: 1,
            name: 'Large',
            dine_in_price_paise: 16000,
            takeaway_price_paise: 17000,
            swiggy_price_paise: 19000,
            zomato_price_paise: 19000,
            stock_item_id: null,
            sort_order: 2,
            is_active: true,
          },
        ],
        addonIds: [],
      },
      {
        id: 2,
        category_id: 1,
        name: 'Espresso',
        short_code: 'ESP',
        has_variants: false,
        dine_in_price_paise: 8000,
        takeaway_price_paise: 8000,
        swiggy_price_paise: 9000,
        zomato_price_paise: 9000,
        stock_item_id: null,
        is_available: true,
        is_veg: true,
        photo_path: null,
        sort_order: 2,
        created_at: '2026-12-13T10:00:00.000Z',
        variants: [],
        addonIds: [],
      },
    ],
  };
}

function makeOrderHistoryEntry(id: number): OrderHistoryEntry {
  return {
    id,
    business_date: '2026-12-16',
    fy_code: '26-27',
    invoice_number: `RC/26-27/${String(id).padStart(4, '0')}`,
    daily_token: id,
    channel: 'TAKEAWAY',
    order_mode: 'COUNTER_PAY',
    table_number: null,
    external_aggregator_id: null,
    customer_id: null,
    gst_liability: 'RESTAURANT_5PCT',
    subtotal_paise: 13333,
    discount_paise: 0,
    discount_approved_by_staff_id: null,
    packaging_paise: 0,
    taxable_paise: 13333,
    cgst_paise: 333,
    sgst_paise: 334,
    round_off_paise: 0,
    total_paise: 14000,
    status: 'SETTLED',
    created_by_staff_id: 1,
    settled_by_staff_id: 1,
    created_at: '2026-12-16T10:00:00.000Z',
    settled_at: '2026-12-16T10:05:00.000Z',
    items: [
      {
        id: id * 10,
        order_id: id,
        menu_item_id: 2,
        variant_id: null,
        item_name_snapshot: 'Espresso',
        qty: 1,
        base_unit_price_paise: 8000,
        addons_unit_total_paise: 0,
        unit_price_paise: 8000,
        discount_paise: 0,
        line_total_paise: 8000,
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
        amount_paise: 14000,
        cash_tendered_paise: 20000,
        reference: null,
        created_at: '2026-12-16T10:05:00.000Z',
      },
    ],
    kots: [],
    creditNote: null,
  };
}

function installApi(overrides: Partial<PosApi> = {}): PosApi {
  const base: PosApi = {
    verifyPin: vi.fn(async () => null),
    verifyOwnerPin: vi.fn(async () => ({
      id: 1,
      name: 'Owner',
      role: 'OWNER' as const,
      is_active: true,
      created_at: '',
    })),
    listStaff: vi.fn(async () => []),
    updateStaffPin: vi.fn(async () => undefined),
    getCatalog: vi.fn(async () => makeCatalog()),
    getSettings: vi.fn(async () => SETTINGS),
    getOwnerSettings: vi.fn(async () => SETTINGS),
    updateSettings: vi.fn(async () => SETTINGS),
    upsertCategory: vi.fn(async () => ({ id: 1, name: 'Beverages', sort_order: 1, is_active: true })),
    upsertMenuItem: vi.fn(async () => makeCatalog().items[1]),
    upsertMenuItemVariant: vi.fn(async () => makeCatalog().items[0].variants[0]),
    upsertAddon: vi.fn(async () => makeCatalog().addons[0]),
    toggleMenuItemAvailability: vi.fn(async () => undefined),
    uploadMenuPhoto: vi.fn(async () => makeCatalog().items[1]),
    removeMenuPhoto: vi.fn(async () => makeCatalog().items[1]),
    getMenuPhotoDataUrl: vi.fn(async () => null),
    importMenuFromJson: vi.fn(async () => ({
      categoriesCount: 0,
      itemsCount: 0,
      variantsCount: 0,
      addonsCount: 0,
    })),
    importMenuFromCsv: vi.fn(async () => ({
      categoriesCount: 0,
      itemsCount: 0,
      variantsCount: 0,
      addonsCount: 0,
    })),
    getOpenOrders: vi.fn(async () => []),
    getOrderById: vi.fn(async () => null),
    listRecentOrders: vi.fn(async () => []),
    saveOpenOrder: vi.fn(async () => ({
      order: {} as never,
      kot: null,
      printResults: [],
    })),
    moveOrMergeTable: vi.fn(async () => ({} as never)),
    cancelKotItem: vi.fn(async () => ({ order: {} as never, cancelKot: {} as never, printResults: [] })),
    settleOrder: vi.fn(async () => ({ result: {} as never, printResults: [] })),
    voidOrderWithCreditNote: vi.fn(async () => ({
      order: {} as never,
      creditNote: {} as never,
      printResults: [],
    })),
    resetTestOrdersForLaunchDay: vi.fn(async () => undefined),
    reprintBill: vi.fn(async () => []),
    printProforma: vi.fn(async () => []),
    reprintKot: vi.fn(async () => []),
    reprintCreditNote: vi.fn(async () => []),
    retryPrint: vi.fn(async () => ({ label: 'Retry', ok: true })),
    retryWhatsappReceipt: vi.fn(async () => ({} as never)),
    selectFolder: vi.fn(async () => null),
    lookupCustomerByPhone: vi.fn(async () => null),
    getInventorySummary: vi.fn(async () => ({
      items: [],
      totalStockWorthPaise: 0,
      lowStockCount: 0,
    })),
    upsertInventoryItem: vi.fn(async () => ({} as InventoryItem)),
    recordStockMovement: vi.fn(async () => ({ item: {} as InventoryItem, movement: {} as never })),
    getDailyReport: vi.fn(async () => ({} as never)),
    getMonthlyReport: vi.fn(async () => ({} as never)),
    exportReportCsv: vi.fn(async () => ({ csv: '' })),
    printDailyZReport: vi.fn(async () => []),
    getPrinterStatus: vi.fn(async () => ({ printerName: 'ATPOS HL-300', status: 'READY' as const })),
    testPrint: vi.fn(async () => []),
    getBackupStatus: vi.fn(async () => ({ lastBackupAt: null, lastBackupPath: null, count: 0 })),
    runBackupNow: vi.fn(async () => ''),
    selectFile: vi.fn(async () => null),
    getUpdateStatus: vi.fn(async () => ({ state: 'unsupported' as const, currentVersion: '0.1.3' })),
    checkForUpdates: vi.fn(async () => ({ state: 'unsupported' as const, currentVersion: '0.1.3' })),
    installUpdate: vi.fn(async () => ({ ok: false })),
    ...overrides,
  };
  (window as unknown as { posApi: PosApi }).posApi = base;
  return base;
}

describe('Batch 3 UI fixes (M6, M7, m2, m3, m4, m5, m6, m8)', () => {
  it('M6/m5/m6: SettingsAndMenuView preserves form if refresh fails, shows From prices & active addons, and switches tab on validation error', async () => {
    const api = installApi();
    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={SETTINGS}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => {
          throw new Error('Refresh failed');
        })}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /ATPOS Printer/i }));
    fireEvent.change(screen.getByLabelText(/Windows Printer Queue Name/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('tab', { name: /Staff PINs/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
    expect(await screen.findByLabelText(/Windows Printer Queue Name/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/Windows printer name is required/i);

    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    expect(screen.getByText('From ₹120.00')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Old Syrup/i })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Extra Shot/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Matcha Latte' } });
    fireEvent.change(screen.getByLabelText(/^Dine-In/i), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Menu Item/i }));
    const dlg = await screen.findByRole('dialog', { name: /Add Menu Item/i });
    fireEvent.change(within(dlg).getByLabelText(/^Owner PIN$/i), { target: { value: '1234' } });
    fireEvent.click(within(dlg).getByRole('button', { name: /Save Menu Item/i }));
    await waitFor(() => expect(api.upsertMenuItem).toHaveBeenCalled());
    expect(await within(dlg).findByText(/Refresh failed/i)).toBeInTheDocument();
    expect((screen.getByLabelText(/Item Name/i) as HTMLInputElement).value).toBe('Matcha Latte');
  });

  it('m2: OrdersHistory shows Cash Tendered/Change and 500-order cap notice', async () => {
    const orders: OrderHistoryEntry[] = Array.from({ length: 500 }, (_, i) => makeOrderHistoryEntry(i + 1));
    installApi({ listRecentOrders: vi.fn(async () => orders) });

    render(<OrdersHistory currencySymbol="₹" onPrintResults={vi.fn()} onStatusMessage={vi.fn()} />);
    expect(await screen.findByText(/latest 500 shown/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText('RC/26-27/0001'));
    expect(await screen.findByText(/Tendered ₹200\.00/i)).toBeInTheDocument();
    expect(screen.getByText(/Change ₹60\.00/i)).toBeInTheDocument();
  });

  it('m3/m4: InventoryView rounds total worth consistently, supports Enter/Escape inline adjust, and hides raw DB IDs from Cashiers', async () => {
    const items: InventoryItem[] = [
      {
        id: 1,
        name: 'Milk',
        unit: 'L',
        current_qty: 0.333,
        unit_cost_paise: 100,
        low_stock_threshold: 1,
        tracking_mode: 'MANUAL',
        is_active: true,
        updated_at: '',
      },
      {
        id: 2,
        name: 'Sugar',
        unit: 'kg',
        current_qty: 0.333,
        unit_cost_paise: 100,
        low_stock_threshold: 1,
        tracking_mode: 'MANUAL',
        is_active: true,
        updated_at: '',
      },
    ];
    const api = installApi({
      getInventorySummary: vi.fn(async () => ({
        items,
        totalStockWorthPaise: 67,
        lowStockCount: 2,
      })),
    });

    const { rerender } = render(
      <InventoryView
        ownerPin={null}
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onCatalogUpdated={vi.fn(async () => undefined)}
        onStatusMessage={vi.fn()}
        onRequestOwnerPin={vi.fn()}
      />,
    );
    expect(screen.getByText('Linked to stock')).toBeInTheDocument();
    expect(screen.queryByText(/Linked \(#1\)/)).not.toBeInTheDocument();

    rerender(
      <InventoryView
        ownerPin="1234"
        session={{ staffId: 1, name: 'Owner', role: 'OWNER' }}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onCatalogUpdated={vi.fn(async () => undefined)}
        onStatusMessage={vi.fn()}
        onRequestOwnerPin={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    expect(await screen.findByText('₹0.67')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /Menu Availability/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Adjust' }));
    const adjInput = screen.getByLabelText(/Adjust stock for Cold Coffee/i);
    fireEvent.keyDown(adjInput, { key: 'Escape' });
    expect(screen.queryByLabelText(/Adjust stock for Cold Coffee/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Adjust' }));
    const adjInput2 = screen.getByLabelText(/Adjust stock for Cold Coffee/i);
    fireEvent.change(adjInput2, { target: { value: '2' } });
    fireEvent.keyDown(adjInput2, { key: 'Enter' });
    await waitFor(() =>
      expect(api.recordStockMovement).toHaveBeenCalledWith(
        expect.objectContaining({ inventoryItemId: 1, movementType: 'ADJUSTMENT', qty: 2, ownerPin: '1234' }),
      ),
    );
  });

  it('M7: PosBilling keeps Hold OwnerPinModal open if saveOpenOrder fails', async () => {
    const api = installApi({
      saveOpenOrder: vi.fn(async () => {
        throw new Error('TABLE_ALREADY_OCCUPIED');
      }),
    });
    render(
      <PosBilling
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={makeCatalog()}
        settings={SETTINGS}
        openOrders={[]}
        onRefreshOpenOrders={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Takeaway/i }));
    fireEvent.click(screen.getByRole('button', { name: /Espresso/i }));
    fireEvent.click(screen.getByRole('button', { name: /Customize Espresso/i }));
    const custDlg = await screen.findByRole('dialog', { name: /Customize Espresso/i });
    fireEvent.change(within(custDlg).getByLabelText(/Line discount rupees/i), { target: { value: '10' } });
    fireEvent.change(within(custDlg).getByLabelText(/Owner PIN for line discount/i), { target: { value: '1234' } });
    fireEvent.click(within(custDlg).getByRole('button', { name: /Update Line|Update Order|Save|Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Hold/i }));
    const holdDlg = await screen.findByRole('dialog', { name: /Approve Discount to Hold Order/i });
    fireEvent.change(within(holdDlg).getByLabelText(/^Owner PIN$/i), { target: { value: '1234' } });
    fireEvent.click(within(holdDlg).getByRole('button', { name: /Approve & Hold/i }));
    await waitFor(() => expect(api.saveOpenOrder).toHaveBeenCalled());
    expect(screen.getByRole('dialog', { name: /Approve Discount to Hold Order/i })).toBeInTheDocument();
  });

  it('m8: CheckoutModal clears manually edited auto-filled guest name when phone changes', async () => {
    installApi({
      lookupCustomerByPhone: vi.fn(async (phone: string) =>
        phone === '+919876543210'
          ? { id: 1, name: 'Asha Rao', phone_e164: '+919876543210', created_at: '', updated_at: '' }
          : null,
      ),
    });

    render(
      <CheckoutModal
        isOpen
        channel="TAKEAWAY"
        tableNumber={null}
        subtotalPaise={8000}
        initialPackagingPaise={0}
        initialDiscountPaise={0}
        existingDiscountApproved
        initialRiderCode=""
        currencySymbol="₹"
        onCancel={vi.fn()}
        onConfirmSettle={vi.fn(async () => undefined)}
      />,
    );

    const phoneInput = screen.getByLabelText(/Customer Phone/i);
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    await waitFor(() => {
      expect((screen.getByLabelText(/Customer Name/i) as HTMLInputElement).value).toBe('Asha Rao');
    });

    fireEvent.change(screen.getByLabelText(/Customer Name/i), { target: { value: 'Asha R' } });
    fireEvent.change(phoneInput, { target: { value: '9876543211' } });
    expect((screen.getByLabelText(/Customer Name/i) as HTMLInputElement).value).toBe('');
  });

  it('BO-M1: ReportsView labels Net Direct Sales and Gross Tender Collected with Net Direct after CN', async () => {
    installApi({
      getDailyReport: vi.fn(async () => ({
        periodType: 'DAILY' as const,
        periodValue: '2026-12-16',
        directOrderCount: 2,
        directGrossPaise: 234000,
        directDiscountPaise: 0,
        directTaxablePaise: 222857,
        directCgstPaise: 5571,
        directSgstPaise: 5572,
        directRoundOffPaise: 0,
        directTotalPaise: 234000,
        cashTotalPaise: 234000,
        upiTotalPaise: 0,
        cardTotalPaise: 0,
        swiggyOrderCount: 0,
        swiggyTotalPaise: 0,
        zomatoOrderCount: 0,
        zomatoTotalPaise: 0,
        aggregatorPayoutTotalPaise: 0,
        voidedCount: 1,
        creditNoteTotalPaise: 50000,
        directCreditNoteTotalPaise: 50000,
        aggregatorCreditNoteTotalPaise: 0,
        creditNoteTaxablePaise: 47619,
        creditNoteCgstPaise: 1190,
        creditNoteSgstPaise: 1191,
        netPayableGstPaise: 8762,
        creditNotes: [],
        topItems: [],
      })),
    });

    render(
      <ReportsView
        ownerPin="1234"
        businessDayCutoffHour={4}
        currencySymbol="₹"
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );
    expect(await screen.findByText('Net Direct Sales')).toBeInTheDocument();
    expect(screen.getByText('Gross Tender Collected')).toBeInTheDocument();
    expect(screen.getByText(/Net Direct \(after CN\): ₹1840\.00/i)).toBeInTheDocument();
  });

  it('BO-m1..m4: Settings validates GSTIN/FSSAI/SAC, shows No Secret Configured, places BMP logo on Printer tab, and blocks 0-price non-variant Quick Add', async () => {
    installApi();
    render(
      <SettingsAndMenuView
        ownerPin="1234"
        settings={SETTINGS}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onSettingsUpdated={vi.fn()}
        onCatalogUpdated={vi.fn(async () => undefined)}
        onOpenOrdersUpdated={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // BO-m2: empty relay_secret shows No Secret Configured
    expect(await screen.findByText('No Secret Configured')).toBeInTheDocument();

    // BO-m1: invalid GSTIN is rejected
    fireEvent.change(screen.getByLabelText(/^GSTIN$/i), { target: { value: 'BADGSTIN' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/15-character Indian GSTIN/i);

    // BO-m3: Thermal Receipt Logo is on Printer tab, not Menu tab
    expect(screen.queryByLabelText(/1-Bit Monochrome BMP Logo Path/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /ATPOS Printer/i }));
    expect(screen.getByLabelText(/1-Bit Monochrome BMP Logo Path/i)).toBeInTheDocument();

    // BO-m4: Quick Add non-variant item with 0 price across all channels is rejected
    fireEvent.click(screen.getByRole('tab', { name: /Menu Import & Photos/i }));
    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Free Water' } });
    fireEvent.change(screen.getByLabelText(/^Dine-In/i), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/^Takeaway/i), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/^Swiggy/i), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/^Zomato/i), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Menu Item/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/positive price/i);
  });

  it('CTR-m1/m2/m3: PinLock clears PIN on error, InventoryView offers Back to Menu Availability, and Void modal has PIN keypad', async () => {
    installApi({
      verifyPin: vi.fn(async () => {
        throw new Error('PIN_RATE_LIMITED');
      }),
      listRecentOrders: vi.fn(async () => [makeOrderHistoryEntry(1)]),
    });

    // CTR-m1
    const { unmount } = render(<PinLock restaurantName="THE RETRO CAFETERIA" onUnlock={vi.fn()} />);
    for (const d of ['9', '9', '9', '9']) {
      fireEvent.click(screen.getByRole('button', { name: d }));
    }
    fireEvent.click(screen.getByRole('button', { name: /Unlock POS/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/30 seconds/i);
    // Dots cleared: pressing Unlock again asks for 4 digits
    fireEvent.click(screen.getByRole('button', { name: /Unlock POS/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 4 digits/i);
    unmount();

    // CTR-m2
    const invRender = render(
      <InventoryView
        ownerPin={null}
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={makeCatalog()}
        currencySymbol="₹"
        onCatalogUpdated={vi.fn(async () => undefined)}
        onStatusMessage={vi.fn()}
        onRequestOwnerPin={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    fireEvent.click(screen.getByRole('button', { name: /Back to Menu Availability/i }));
    expect(screen.getByText('Cold Coffee')).toBeInTheDocument();
    invRender.unmount();

    // CTR-m3
    render(<OrdersHistory currencySymbol="₹" onPrintResults={vi.fn()} onStatusMessage={vi.fn()} />);
    fireEvent.click(await screen.findByText('RC/26-27/0001'));
    fireEvent.click(await screen.findByRole('button', { name: /Void \(Credit Note\)/i }));
    const keypad = await screen.findByLabelText(/Void PIN keypad/i);
    fireEvent.click(within(keypad).getByRole('button', { name: '1' }));
    fireEvent.click(within(keypad).getByRole('button', { name: '2' }));
    fireEvent.click(within(keypad).getByRole('button', { name: '3' }));
    fireEvent.click(within(keypad).getByRole('button', { name: '4' }));
    expect((screen.getByLabelText(/^Owner PIN$/i) as HTMLInputElement).value).toBe('1234');
  });
});
