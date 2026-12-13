// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Addon,
  Category,
  MenuItem,
  MenuItemVariant,
  OrderWithItems,
  RestaurantSettings,
  StaffSession,
} from '@retro/shared';
import App from '../App';

interface MockMenuItem extends MenuItem {
  variants: MenuItemVariant[];
  addonIds: number[];
}

const SAMPLE_SETTINGS: RestaurantSettings = {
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
  backup_dir: '',
  backup_retention_days: 30,
  relay_url: '',
  relay_secret: '',
  whatsapp_template_name: 'retro_bill_receipt',
};

const SAMPLE_CATEGORIES: Category[] = [
  { id: 1, name: 'Cold Coffee & Frappes', sort_order: 1, is_active: true },
  { id: 2, name: 'Quick Bites & Fries', sort_order: 2, is_active: true },
];

const SAMPLE_ADDONS: Addon[] = [
  {
    id: 1,
    name: 'Add Ice Cream Scoop',
    price_paise: 3500,
    stock_item_id: null,
    is_global: false,
    is_active: true,
    sort_order: 1,
  },
  {
    id: 2,
    name: 'Extra Cheese',
    price_paise: 2000,
    stock_item_id: null,
    is_global: true,
    is_active: true,
    sort_order: 2,
  },
];

const SAMPLE_ITEMS: MockMenuItem[] = [
  {
    id: 10,
    category_id: 1,
    name: 'Classic Cold Coffee',
    short_code: 'CCF',
    has_variants: true,
    dine_in_price_paise: 14000,
    takeaway_price_paise: 15000,
    swiggy_price_paise: 16800,
    zomato_price_paise: 16800,
    stock_item_id: null,
    is_available: true,
    sort_order: 1,
    created_at: '2026-12-13T10:00:00.000Z',
    variants: [
      {
        id: 101,
        menu_item_id: 10,
        name: 'Regular',
        dine_in_price_paise: 14000,
        takeaway_price_paise: 15000,
        swiggy_price_paise: 16800,
        zomato_price_paise: 16800,
        stock_item_id: null,
        sort_order: 1,
        is_active: true,
      },
      {
        id: 102,
        menu_item_id: 10,
        name: 'Large',
        dine_in_price_paise: 18000,
        takeaway_price_paise: 19000,
        swiggy_price_paise: 21600,
        zomato_price_paise: 21600,
        stock_item_id: null,
        sort_order: 2,
        is_active: true,
      },
    ],
    addonIds: [1],
  },
  {
    id: 20,
    category_id: 2,
    name: 'Classic Salted Fries',
    short_code: 'CSF',
    has_variants: false,
    dine_in_price_paise: 10000,
    takeaway_price_paise: 11000,
    swiggy_price_paise: 12000,
    zomato_price_paise: 12000,
    stock_item_id: null,
    is_available: true,
    sort_order: 2,
    created_at: '2026-12-13T10:00:00.000Z',
    variants: [],
    addonIds: [],
  },
];

function createSettledOrderMock(overrides?: Partial<OrderWithItems>): OrderWithItems {
  return {
    id: 501,
    channel: 'TAKEAWAY',
    order_mode: 'COUNTER_PAY',
    table_number: null,
    external_aggregator_id: null,
    status: 'SETTLED',
    gst_liability: 'RESTAURANT_5PCT',
    business_date: '2026-12-13',
    daily_token: 1,
    invoice_number: 'RC/26-27/0001',
    fy_code: '26-27',
    customer_id: null,
    subtotal_paise: 10000,
    packaging_paise: 0,
    discount_paise: 0,
    discount_approved_by_staff_id: null,
    taxable_paise: 9524,
    cgst_paise: 238,
    sgst_paise: 238,
    round_off_paise: 0,
    total_paise: 10000,
    created_by_staff_id: 2,
    settled_by_staff_id: 2,
    created_at: '2026-12-13T10:00:00.000Z',
    settled_at: '2026-12-13T10:01:00.000Z',
    items: [],
    payments: [],
    customer: null,
    ...overrides,
  };
}

function installMockPosApi(overrides: Record<string, unknown> = {}) {
  const cashierSession: StaffSession = { staffId: 2, name: 'Cashier', role: 'CASHIER' };

  const api = {
    verifyPin: vi.fn(async (pin: string) => (pin === '0000' ? cashierSession : null)),
    verifyOwnerPin: vi.fn(async (pin: string) =>
      pin === '1234'
        ? { id: 1, name: 'Owner', role: 'OWNER' as const, is_active: true, created_at: '' }
        : null,
    ),
    updateStaffPin: vi.fn(async () => undefined),
    listStaff: vi.fn(async () => []),
    getCatalog: vi.fn(async () => ({
      categories: SAMPLE_CATEGORIES,
      items: SAMPLE_ITEMS,
      addons: SAMPLE_ADDONS,
    })),
    upsertCategory: vi.fn(async () => SAMPLE_CATEGORIES[0]),
    upsertMenuItem: vi.fn(async () => SAMPLE_ITEMS[0]),
    toggleMenuItemAvailability: vi.fn(async () => undefined),
    importMenuFromJson: vi.fn(async () => ({
      categoriesCount: 2,
      itemsCount: 2,
      variantsCount: 2,
      addonsCount: 2,
    })),
    importMenuFromCsv: vi.fn(async () => ({
      categoriesCount: 2,
      itemsCount: 2,
      variantsCount: 2,
      addonsCount: 2,
    })),
    getOpenOrders: vi.fn(async () => []),
    getOrderById: vi.fn(async () => null),
    listRecentOrders: vi.fn(async () => []),
    saveOpenOrder: vi.fn(async () => ({
      order: createSettledOrderMock({ status: 'OPEN', invoice_number: null }),
      printResults: [{ label: 'KOT #1', ok: true }],
    })),
    moveOrMergeTable: vi.fn(async () => createSettledOrderMock({ status: 'OPEN', table_number: 'T2' })),
    cancelKotItem: vi.fn(async () => ({
      order: createSettledOrderMock({ status: 'OPEN' }),
      cancelKot: { id: 1 },
      printResults: [{ label: 'Cancel KOT', ok: true }],
    })),
    settleOrder: vi.fn(async () => ({
      result: { order: createSettledOrderMock(), kots: [], outboxItem: null },
      printResults: [{ label: 'Bill RC/26-27/0001', ok: true }],
    })),
    voidOrderWithCreditNote: vi.fn(async () => ({
      order: createSettledOrderMock({ status: 'VOIDED' }),
      creditNote: { credit_note_number: 'CN/26-27/0001' },
      printResults: [{ label: 'Credit Note', ok: true }],
    })),
    resetTestOrdersForLaunchDay: vi.fn(async () => undefined),
    lookupCustomerByPhone: vi.fn(async () => null),
    getSettings: vi.fn(async () => SAMPLE_SETTINGS),
    updateSettings: vi.fn(async () => SAMPLE_SETTINGS),
    getInventorySummary: vi.fn(async () => ({
      items: [],
      totalStockWorthPaise: 0,
      lowStockCount: 0,
    })),
    recordStockMovement: vi.fn(async () => undefined),
    upsertInventoryItem: vi.fn(async () => undefined),
    getDailyReport: vi.fn(async () => null),
    getMonthlyReport: vi.fn(async () => null),
    exportReportCsv: vi.fn(async () => ({ csv: '' })),
    runBackupNow: vi.fn(async () => '/tmp/backup.sqlite'),
    printProforma: vi.fn(async () => [{ label: 'Proforma', ok: true }]),
    reprintBill: vi.fn(async () => [{ label: 'Bill Reprint', ok: true }]),
    reprintKot: vi.fn(async () => [{ label: 'KOT Reprint', ok: true }]),
    testPrint: vi.fn(async () => [
      { label: 'Test Bill', ok: true },
      { label: 'Test KOT', ok: true },
    ]),
    retryPrint: vi.fn(async () => ({ label: 'Retry', ok: true })),
    selectFolder: vi.fn(async () => null),
    selectFile: vi.fn(async () => null),
    ...overrides,
  };

  (window as unknown as { posApi: typeof api }).posApi = api;
  return api;
}

async function loginAsCashier() {
  for (const digit of ['0', '0', '0', '0']) {
    fireEvent.keyDown(window, { key: digit });
  }
  fireEvent.keyDown(window, { key: 'Enter' });
  await waitFor(() => {
    expect(screen.getByLabelText(/search menu items/i)).toBeInTheDocument();
  });
}

describe('Keyboard-first POS UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('unlocks via PinLock keyboard digits + Enter, handles F1-F5 channel shortcuts, and Esc search clear', async () => {
    installMockPosApi();
    render(<App />);

    expect(screen.getByText(/enter staff pin/i)).toBeInTheDocument();
    await loginAsCashier();

    // F1 focuses search input
    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.keyDown(window, { key: 'F1' });
    expect(document.activeElement).toBe(searchInput);

    // Search filters by short code
    fireEvent.change(searchInput, { target: { value: 'CCF' } });
    expect(screen.getByText('Classic Cold Coffee')).toBeInTheDocument();
    expect(screen.queryByText('Classic Salted Fries')).not.toBeInTheDocument();

    // Esc clears search
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(searchInput.value).toBe('');
    expect(screen.getByText('Classic Salted Fries')).toBeInTheDocument();

    // F2-F5 switch channels
    fireEvent.keyDown(window, { key: 'F2' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);

    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    fireEvent.keyDown(window, { key: 'F4' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/swiggy/i);
    expect(screen.getByLabelText(/rider pickup code/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'F5' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/zomato/i);
  });

  it('supports VariantAddonModal selection, quick kitchen note chips, and Split Line', async () => {
    installMockPosApi();
    render(<App />);
    await loginAsCashier();

    // Switch to Dine-In (F2)
    fireEvent.keyDown(window, { key: 'F2' });

    // Click item with variants -> opens VariantAddonModal
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Large/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Large/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Add Ice Cream Scoop/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Less Spicy/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Add to Order/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Line added with Large + Add Ice Cream Scoop + note Less Spicy
    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Large\)/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText(/Add Ice Cream Scoop/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText(/Less Spicy/i)).toBeInTheDocument();

    // Split Line duplicates item as a separate cart line so different kitchen notes can be applied
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Split Line/i }));
    const splitNoteDialog = await screen.findByRole('dialog');
    fireEvent.click(within(splitNoteDialog).getByRole('button', { name: /No Onion/i }));
    fireEvent.click(within(splitNoteDialog).getByRole('button', { name: /Apply/i }));

    expect(within(cartPanel).getAllByText(/Classic Cold Coffee \(Large\)/i)).toHaveLength(2);
    expect(within(cartPanel).getByText(/No Onion/i)).toBeInTheDocument();
  });

  it('calculates Cash change due, supports Split tender & inline Owner PIN for discount, and blocks double-Enter settlement', async () => {
    let resolveSettle!: (val: unknown) => void;
    const settlePromise = new Promise((resolve) => {
      resolveSettle = resolve;
    });

    const api = installMockPosApi({
      settleOrder: vi.fn(() => settlePromise),
    });

    render(<App />);
    await loginAsCashier();

    // Takeaway channel (F3) -> Salted Fries = Rs.110.00
    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    // F9 opens CheckoutModal; Esc closes it; F9 reopens it
    fireEvent.keyDown(window, { key: 'F9' });
    let checkout = await screen.findByRole('dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'F9' });
    checkout = await screen.findByRole('dialog');

    // Cash quick denomination + Change Due
    fireEvent.click(within(checkout).getByRole('button', { name: /₹?500|Rs\.?500/i }));
    expect(within(checkout).getByTestId('change-due')).toHaveTextContent(/390\.00/);

    // Switch to Split (Cash + UPI)
    fireEvent.click(within(checkout).getByRole('button', { name: /Split/i }));
    const cashInput = within(checkout).getByLabelText(/Cash Amount/i) as HTMLInputElement;
    const upiInput = within(checkout).getByLabelText(/UPI Amount/i) as HTMLInputElement;
    fireEvent.change(cashInput, { target: { value: '60' } });
    expect(upiInput.value).toBe('50');

    // Enter discount -> requires inline Owner PIN
    const discountInput = within(checkout).getByLabelText(/Discount/i);
    fireEvent.change(discountInput, { target: { value: '10' } });
    const ownerPinInput = within(checkout).getByLabelText(/Owner PIN/i);
    fireEvent.change(ownerPinInput, { target: { value: '1234' } });

    // Re-sync split amounts after Rs.10 discount (Grand Total = Rs.100.00)
    fireEvent.change(cashInput, { target: { value: '60' } });
    expect(upiInput.value).toBe('40');

    // Rapid double-Enter while settleOrder is in-flight must only trigger settleOrder ONCE
    const settleBtn = within(checkout).getByRole('button', { name: /Confirm & Settle/i });
    fireEvent.click(settleBtn);
    fireEvent.keyDown(checkout, { key: 'Enter' });
    fireEvent.click(settleBtn);

    expect(api.settleOrder).toHaveBeenCalledTimes(1);

    // Resolve with a failed print job to verify non-blocking Retry Print toast
    resolveSettle({
      result: { order: createSettledOrderMock(), kots: [], outboxItem: null },
      printResults: [
        { label: 'Bill RC/26-27/0001', ok: false, timedOut: true, error: 'Printer offline', rawBase64: 'AQID' },
      ],
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const retryBtn = await screen.findByRole('button', { name: /Retry Print/i });
    expect(retryBtn).toBeInTheDocument();
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(api.retryPrint).toHaveBeenCalledTimes(1);
    });
  });
});
