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
import { PosBilling } from '../components/PosBilling';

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
  const ownerSession: StaffSession = { staffId: 1, name: 'Owner', role: 'OWNER' };

  const api = {
    verifyPin: vi.fn(async (pin: string) => {
      if (pin === '0000') return cashierSession;
      if (pin === '1234') return ownerSession;
      return null;
    }),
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
    importMenuFromJson: vi.fn(async (_payload: unknown, _ownerPin: string) => ({
      categoriesCount: 2,
      itemsCount: 2,
      variantsCount: 2,
      addonsCount: 2,
    })),
    importMenuFromCsv: vi.fn(async (_csvText: string, _ownerPin: string) => ({
      categoriesCount: 2,
      itemsCount: 2,
      variantsCount: 2,
      addonsCount: 2,
    })),
    getOpenOrders: vi.fn(async () => []),
    getOrderById: vi.fn(async () => null),
    listRecentOrders: vi.fn(async () => []),
    saveOpenOrder: vi.fn(async (_input: unknown) => ({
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
  await screen.findByLabelText(/search menu items/i);
  await screen.findByRole('button', { name: /Classic Salted Fries/i });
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

  it('ignores F1-F5 global shortcuts while CheckoutModal is open and does not settle on Enter from Cancel button', async () => {
    const api = installMockPosApi();
    render(<App />);
    await loginAsCashier();

    // Select Takeaway (F3) and add Salted Fries
    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    // Open CheckoutModal via F9
    fireEvent.keyDown(window, { key: 'F9' });
    const checkout = await screen.findByRole('dialog');

    // F2 must be ignored while modal is open
    fireEvent.keyDown(window, { key: 'F2' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    // Pressing Enter while Cancel button is focused must NOT call settleOrder
    const cancelBtn = within(checkout).getByRole('button', { name: /Cancel \(Esc\)/i });
    cancelBtn.focus();
    fireEvent.keyDown(cancelBtn, { key: 'Enter' });
    expect(api.settleOrder).not.toHaveBeenCalled();
  });

  it('requires Owner PIN when lowering an already-approved non-zero discount', async () => {
    const openTableOrder = createSettledOrderMock({
      id: 701,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      subtotal_paise: 14000,
      discount_paise: 2000,
      discount_approved_by_staff_id: 1,
      total_paise: 12000,
      items: [
        {
          id: 901,
          order_id: 701,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          qty: 1,
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          line_total_paise: 10000,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
      ],
    });

    installMockPosApi({
      getOpenOrders: vi.fn(async () => [openTableOrder]),
    });

    render(<App />);
    await loginAsCashier();

    // Load T1 open order via TableGridModal
    fireEvent.keyDown(window, { key: 'F2' });
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    const tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Open CheckoutModal: initial discount 20 is already approved -> no Owner PIN prompt yet
    fireEvent.keyDown(window, { key: 'F9' });
    const checkout = await screen.findByRole('dialog');
    expect(within(checkout).queryByLabelText(/Owner PIN/i)).not.toBeInTheDocument();

    // Lowering discount from 20 to 10 must trigger inline Owner PIN prompt
    const discountInput = within(checkout).getByLabelText(/Discount/i);
    fireEvent.change(discountInput, { target: { value: '10' } });
    expect(within(checkout).getByLabelText(/Owner PIN/i)).toBeInTheDocument();
  });

  it('guards Customize on persisted orderItemId lines: drops orderItemId on unprinted variant change and locks variant/addons when kotPrintedQty > 0', async () => {
    const openTableOrder = createSettledOrderMock({
      id: 702,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T2',
      status: 'OPEN',
      invoice_number: null,
      items: [
        {
          id: 910,
          order_id: 702,
          menu_item_id: 10,
          variant_id: 101,
          item_name_snapshot: 'Classic Cold Coffee (Regular)',
          qty: 1,
          base_unit_price_paise: 14000,
          addons_unit_total_paise: 0,
          unit_price_paise: 14000,
          line_total_paise: 14000,
          kot_printed_qty: 0,
          notes: null,
          addons: [],
        },
        {
          id: 911,
          order_id: 702,
          menu_item_id: 10,
          variant_id: 101,
          item_name_snapshot: 'Classic Cold Coffee (Regular)',
          qty: 2,
          base_unit_price_paise: 14000,
          addons_unit_total_paise: 0,
          unit_price_paise: 14000,
          line_total_paise: 28000,
          kot_printed_qty: 2,
          notes: null,
          addons: [],
        },
      ],
    });

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => [openTableOrder]),
    });

    render(<App />);
    await loginAsCashier();

    // Load T2 open order
    fireEvent.keyDown(window, { key: 'F2' });
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    const tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /T2/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const cartPanel = screen.getByTestId('cart-panel');
    const customizeBtns = within(cartPanel).getAllByRole('button', { name: /Customize/i });
    expect(customizeBtns).toHaveLength(2);

    // 1. Customize printed line (index 1, kotPrintedQty = 2): variant & add-ons must be disabled, qty cannot drop below 2
    fireEvent.click(customizeBtns[1]);
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Large/i })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /Add Ice Cream Scoop/i })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '-' })).toBeDisabled();
    expect(within(dialog).getByText(/Cancel KOT Owner-PIN/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /Cancel$/i }));

    // 2. Customize unprinted line (index 0, kotPrintedQty = 0, orderItemId = 910): changing variant clears orderItemId on saveOpenOrder
    fireEvent.click(customizeBtns[0]);
    dialog = await screen.findByRole('dialog');
    const largeBtn = within(dialog).getByRole('button', { name: /Large/i });
    expect(largeBtn).not.toBeDisabled();
    fireEvent.click(largeBtn);
    fireEvent.click(within(dialog).getByRole('button', { name: /Update Line/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(within(cartPanel).getByRole('button', { name: /Hold \/ Save KOT/i }));
    await waitFor(() => {
      expect(api.saveOpenOrder).toHaveBeenCalledTimes(1);
    });

    const savedPayload = api.saveOpenOrder.mock.calls[0][0] as {
      items: Array<{ orderItemId?: number; variantId?: number | null }>;
    };
    const updatedFirstLine = savedPayload.items.find((i) => i.variantId === 102);
    expect(updatedFirstLine).toBeDefined();
    expect(updatedFirstLine?.orderItemId).toBeUndefined();
    const printedLine = savedPayload.items.find((i) => i.orderItemId === 911);
    expect(printedLine).toBeDefined();
  });

  it('blocks F1-F5, F9, and Esc shortcuts on PosBilling while App OwnerPinModal is open', async () => {
    installMockPosApi();
    render(<App />);
    await loginAsCashier();

    // Switch to Takeaway (F3), add item, and type a search query
    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'CSF' } });

    // Open App.tsx's OwnerPinModal by clicking Settings & Menu as Cashier
    fireEvent.click(screen.getByRole('button', { name: /Settings & Menu/i }));
    const ownerDialog = await screen.findByRole('dialog', { name: /Owner Authorization Required/i });
    expect(ownerDialog).toBeInTheDocument();

    // F2-F5, F9, and Esc must NOT leak to PosBilling behind OwnerPinModal
    fireEvent.keyDown(window, { key: 'F2' });
    fireEvent.keyDown(window, { key: 'F4' });
    fireEvent.keyDown(window, { key: 'F5' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    fireEvent.keyDown(window, { key: 'F9' });
    expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(searchInput.value).toBe('CSF');
  });

  it('shows an explicit error banner on malformed menu JSON import without opening OwnerPinModal and surfaces async IPC errors', async () => {
    const api = installMockPosApi({
      selectFile: vi.fn(async () => ({
        path: 'C:\\menu-broken.json',
        contentText: '{ malformed json',
      })),
      testPrint: vi.fn(async () => {
        throw new Error('Spooler IPC failed');
      }),
    });

    render(<App />);
    // Log in as Owner ('1234')
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.keyDown(window, { key: digit });
    }
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByLabelText(/search menu items/i);

    fireEvent.click(screen.getByRole('button', { name: /Settings & Menu/i }));
    await screen.findByText(/Menu Management/i);

    // Click Import Menu JSON / CSV with malformed JSON
    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/invalid menu json/i);
    expect(screen.queryByRole('dialog', { name: /Authorize Menu Import/i })).not.toBeInTheDocument();
    expect(api.importMenuFromJson).not.toHaveBeenCalled();

    // Async IPC error on Test Print surfaces in error banner
    fireEvent.click(screen.getByRole('button', { name: /Test Print Bill \+ KOT/i }));
    const printAlert = await screen.findByRole('alert');
    expect(printAlert.textContent).toMatch(/Spooler IPC failed/i);
  });

  it('surfaces IPC errors in TableGridModal, OrdersHistory, and ReportsView, and locks Current Qty when editing InventoryItem', async () => {
    const openTableOrder = createSettledOrderMock({
      id: 705,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      items: [],
    });
    const settledHistoryOrder = {
      ...createSettledOrderMock({ id: 706, invoice_number: 'RC/26-27/0099' }),
      kots: [],
      creditNote: null,
    };

    installMockPosApi({
      getOpenOrders: vi.fn(async () => [openTableOrder]),
      printProforma: vi.fn(async () => {
        throw new Error('Proforma printer offline');
      }),
      listRecentOrders: vi.fn(async () => [settledHistoryOrder]),
      reprintBill: vi.fn(async () => {
        throw new Error('Reprint IPC failed');
      }),
      getDailyReport: vi.fn(async () => ({
        periodType: 'DAILY',
        periodValue: '2026-12-13',
        directOrderCount: 0,
        directGrossPaise: 0,
        directDiscountPaise: 0,
        directTaxablePaise: 0,
        directCgstPaise: 0,
        directSgstPaise: 0,
        directRoundOffPaise: 0,
        directTotalPaise: 0,
        cashTotalPaise: 0,
        upiTotalPaise: 0,
        swiggyOrderCount: 0,
        swiggyTotalPaise: 0,
        zomatoOrderCount: 0,
        zomatoTotalPaise: 0,
        aggregatorPayoutTotalPaise: 0,
        voidedCount: 0,
        creditNoteTotalPaise: 0,
        creditNoteTaxablePaise: 0,
        creditNoteCgstPaise: 0,
        creditNoteSgstPaise: 0,
        netPayableGstPaise: 0,
        creditNotes: [],
        topItems: [],
      })),
      exportReportCsv: vi.fn(async () => {
        throw new Error('CSV disk full');
      }),
      getInventorySummary: vi.fn(async () => ({
        items: [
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
        ],
        totalStockWorthPaise: 28800,
        lowStockCount: 0,
      })),
    });

    render(<App />);
    for (const digit of ['1', '2', '3', '4']) {
      fireEvent.keyDown(window, { key: digit });
    }
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByLabelText(/search menu items/i);

    // 1. TableGridModal Proforma error
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    const tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^Proforma$/i }));
    expect(await within(tableDialog).findByRole('alert')).toHaveTextContent(/Proforma printer offline/i);
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Close table grid/i }));

    // 2. OrdersHistory Reprint Bill error
    fireEvent.click(screen.getByRole('button', { name: /^Orders$/i }));
    const reprintBtn = await screen.findByRole('button', { name: /Reprint Bill/i });
    fireEvent.click(reprintBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Reprint IPC failed/i);

    // 3. ReportsView Export CSV error
    fireEvent.click(screen.getByRole('button', { name: /^Reports$/i }));
    const exportBtn = await screen.findByRole('button', { name: /Export CSV/i });
    fireEvent.click(exportBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/CSV disk full/i);

    // 4. InventoryView Edit disables Current Qty & shows audit-trail guidance
    fireEvent.click(screen.getByRole('button', { name: /^Inventory$/i }));
    const editBtn = await screen.findByRole('button', { name: /^Edit$/i });
    fireEvent.click(editBtn);
    const invDialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(invDialog).getByDisplayValue('24')).toBeDisabled();
    expect(within(invDialog).getByText(/Use Purchase \/ Wastage \/ Adjustment to change stock qty/i)).toBeInTheDocument();
  });

  it('gates PosBilling global F1-F5, F9, Esc shortcuts when isActiveTab is false', () => {
    installMockPosApi();
    const { rerender } = render(
      <PosBilling
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={{ categories: SAMPLE_CATEGORIES, items: SAMPLE_ITEMS, addons: SAMPLE_ADDONS }}
        settings={SAMPLE_SETTINGS}
        openOrders={[]}
        isActiveTab={false}
        onRefreshOpenOrders={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'CSF' } });

    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(searchInput.value).toBe('CSF');

    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F9' });
    expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();

    rerender(
      <PosBilling
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={{ categories: SAMPLE_CATEGORIES, items: SAMPLE_ITEMS, addons: SAMPLE_ADDONS }}
        settings={SAMPLE_SETTINGS}
        openOrders={[]}
        isActiveTab={true}
        onRefreshOpenOrders={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    fireEvent.keyDown(window, { key: 'F3' });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
  });

  it('focuses modal dialogs on mount, blurs search on modal open, and settles cleanly on F9 then Enter without triggering search', async () => {
    const api = installMockPosApi();
    render(<App />);
    await loginAsCashier();

    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    // Focus search input and type 'CCF' (a variant item)
    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.keyDown(window, { key: 'F1' });
    expect(document.activeElement).toBe(searchInput);
    fireEvent.change(searchInput, { target: { value: 'CCF' } });

    // Press F9 -> blurs searchInput, focuses CheckoutModal dialog
    fireEvent.keyDown(window, { key: 'F9' });
    const checkoutDialog = await screen.findByRole('dialog', { name: /Checkout/i });
    expect(document.activeElement).toBe(checkoutDialog);

    // Search input Enter guard must ignore Enter while modal is open
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: /Customize Classic Cold Coffee/i })).not.toBeInTheDocument();

    // Pressing Enter on window settles CheckoutModal cleanly
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => {
      expect(api.settleOrder).toHaveBeenCalledTimes(1);
    });
  });

  it('exposes Held Orders (N) button in TAKEAWAY channel and loads held takeaway orders', async () => {
    const heldTakeaway = createSettledOrderMock({
      id: 801,
      channel: 'TAKEAWAY',
      order_mode: 'COUNTER_PAY',
      table_number: null,
      status: 'OPEN',
      invoice_number: null,
      daily_token: 7,
      total_paise: 11000,
      items: [
        {
          id: 951,
          order_id: 801,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          qty: 1,
          base_unit_price_paise: 11000,
          addons_unit_total_paise: 0,
          unit_price_paise: 11000,
          line_total_paise: 11000,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
      ],
    });

    installMockPosApi({
      getOpenOrders: vi.fn(async () => [heldTakeaway]),
    });
    render(<App />);
    await loginAsCashier();

    fireEvent.keyDown(window, { key: 'F3' });
    const heldBtn = screen.getByRole('button', { name: /Held Orders \(1\)/i });
    fireEvent.click(heldBtn);

    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    expect(document.activeElement).toBe(tableDialog);
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Token #7/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(within(screen.getByTestId('cart-panel')).getByText(/Open Tab #7/i)).toBeInTheDocument();
  });

  it('preserves unsaved cart lines on cancelKotItem, clears conflicting selectedTable on moveOrMerge, and confirms before discarding unsaved cart', async () => {
    const openT1Order = createSettledOrderMock({
      id: 810,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      discount_paise: 1000,
      discount_approved_by_staff_id: 1,
      items: [
        {
          id: 960,
          order_id: 810,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          qty: 2,
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          line_total_paise: 20000,
          kot_printed_qty: 2,
          notes: 'Extra Crispy',
          addons: [],
        },
      ],
    });

    const afterCancelOrder = {
      ...openT1Order,
      items: [
        {
          ...openT1Order.items[0],
          qty: 1,
          kot_printed_qty: 1,
          line_total_paise: 10000,
        },
      ],
    };

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => [openT1Order]),
      cancelKotItem: vi.fn(async () => ({
        order: afterCancelOrder,
        cancelKot: { id: 1 },
        printResults: [{ label: 'Cancel KOT', ok: true }],
      })),
    });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(<App />);
    await loginAsCashier();

    // Load T1
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    let tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Discount row appears in PosBilling summary (Minor #2)
    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText('Discount')).toBeInTheDocument();

    // Kitchen notes are locked on KOT-printed line (M6)
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize/i }));
    const customDialog = await screen.findByRole('dialog');
    expect(document.activeElement).toBe(customDialog);
    expect(within(customDialog).getByText(/Notes locked after KOT print — use Split Line for new items/i)).toBeInTheDocument();
    expect(within(customDialog).getByLabelText(/Custom kitchen note/i)).toBeDisabled();
    expect(within(customDialog).getByRole('button', { name: /Less Spicy/i })).toBeDisabled();
    fireEvent.click(within(customDialog).getByRole('button', { name: /Update Line/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Add an unsaved line (Classic Cold Coffee Regular)
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addDialog = await screen.findByRole('dialog');
    fireEvent.click(within(addDialog).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Cancel 1 qty of printed Classic Salted Fries -> unsaved Classic Cold Coffee must remain in cart!
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Decrease quantity of Classic Salted Fries/i }));
    const cancelDialog = await screen.findByRole('dialog', { name: /Cancel KOT Item/i });
    fireEvent.change(within(cancelDialog).getByLabelText(/Cancellation Reason/i), {
      target: { value: 'Guest reduced' },
    });
    fireEvent.change(within(cancelDialog).getByLabelText(/Owner PIN/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(cancelDialog).getByRole('button', { name: /Approve & Print Cancel KOT/i }));

    await waitFor(() => expect(api.cancelKotItem).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();

    // Switching channel with unsaved line prompts window.confirm; cancelling keeps cart & channel
    fireEvent.keyDown(window, { key: 'F3' });
    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();

    confirmSpy.mockRestore();
  });

  it('locks CheckoutModal close/Esc while submitting, prevents F9 while holdingOrder, and clears cart even if refresh fails', async () => {
    let resolveSettle!: (val: unknown) => void;
    const settlePromise = new Promise((resolve) => {
      resolveSettle = resolve;
    });
    let resolveHold!: (val: unknown) => void;
    const holdPromise = new Promise((resolve) => {
      resolveHold = resolve;
    });

    const api = installMockPosApi({
      saveOpenOrder: vi.fn(() => holdPromise),
      settleOrder: vi.fn(() => settlePromise),
      getOpenOrders: vi.fn(async () => []),
    });

    render(<App />);
    await loginAsCashier();

    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    // Trigger Hold/Save KOT -> disables Checkout (F9) and F9 while in-flight
    const holdBtn = screen.getByRole('button', { name: /Hold \/ Save KOT/i });
    const checkoutBtn = screen.getByRole('button', { name: /Checkout \(F9\)/i });
    fireEvent.click(holdBtn);
    fireEvent.click(holdBtn);
    expect(api.saveOpenOrder).toHaveBeenCalledTimes(1);
    expect(checkoutBtn).toBeDisabled();

    fireEvent.keyDown(window, { key: 'F9' });
    expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();

    // Make subsequent refresh reject to ensure cart still clears immediately on saveOpenOrder resolution
    api.getOpenOrders.mockRejectedValueOnce(new Error('Refresh failed'));
    resolveHold({
      order: createSettledOrderMock({ id: 999, status: 'OPEN', invoice_number: null, daily_token: 9 }),
      printResults: [],
    });

    await waitFor(() => {
      expect(within(screen.getByTestId('cart-panel')).queryByText(/Classic Salted Fries/i)).not.toBeInTheDocument();
    });

    // Now test CheckoutModal submitting lock + refresh failure on settle
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F9' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    fireEvent.click(within(checkout).getByRole('button', { name: /Confirm & Settle/i }));

    expect(within(checkout).getByRole('button', { name: /Close checkout/i })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: /Checkout/i })).toBeInTheDocument();

    api.getOpenOrders.mockRejectedValueOnce(new Error('Refresh failed'));
    resolveSettle({
      result: { order: createSettledOrderMock(), kots: [], outboxItem: null },
      printResults: [],
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();
    });
    expect(within(screen.getByTestId('cart-panel')).queryByText(/Classic Salted Fries/i)).not.toBeInTheDocument();
  });

  it('handles Split Line cancel without mutating cart, resets aggregator inputs on channel switch, marks variantless items unavailable, and syncs cashTendered until edited', async () => {
    const variantlessItem: MockMenuItem = {
      id: 30,
      category_id: 1,
      name: 'Broken Variant Item',
      short_code: 'BVI',
      has_variants: true,
      dine_in_price_paise: 10000,
      takeaway_price_paise: 10000,
      swiggy_price_paise: 10000,
      zomato_price_paise: 10000,
      stock_item_id: null,
      is_available: true,
      sort_order: 3,
      created_at: '2026-12-13T10:00:00.000Z',
      variants: [],
      addonIds: [],
    };

    installMockPosApi({
      getCatalog: vi.fn(async () => ({
        categories: SAMPLE_CATEGORIES,
        items: [...SAMPLE_ITEMS, variantlessItem],
        addons: SAMPLE_ADDONS,
      })),
    });

    render(<App />);
    await loginAsCashier();

    // Variantless active item must be disabled
    expect(screen.getByRole('button', { name: /Broken Variant Item/i })).toBeDisabled();

    // Swiggy rider code & packaging reset on channel switch
    fireEvent.keyDown(window, { key: 'F4' });
    const riderInput = screen.getByLabelText(/Rider Pickup Code/i) as HTMLInputElement;
    const pkgInput = screen.getByLabelText(/Packaging \/ Adj/i) as HTMLInputElement;
    fireEvent.change(riderInput, { target: { value: '1234' } });
    fireEvent.change(pkgInput, { target: { value: '25' } });
    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.keyDown(window, { key: 'F4' });
    expect((screen.getByLabelText(/Rider Pickup Code/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Packaging \/ Adj/i) as HTMLInputElement).value).toBe('0');

    // Split Line Cancel / Esc does NOT insert duplicate line
    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    const cartPanel = screen.getByTestId('cart-panel');
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Split Line/i }));
    const splitDialog = await screen.findByRole('dialog', { name: /Split Line Kitchen Notes/i });
    fireEvent.click(within(splitDialog).getByRole('button', { name: /Cancel/i }));
    expect(within(cartPanel).getAllByText(/Classic Salted Fries/i)).toHaveLength(1);

    // CheckoutModal cashTendered syncs with packaging/discount until cash field is edited
    fireEvent.keyDown(window, { key: 'F9' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    const cashTendered = within(checkout).getByLabelText(/Cash Tendered/i) as HTMLInputElement;
    expect(cashTendered.value).toBe('110');
    fireEvent.change(within(checkout).getByLabelText(/Packaging/i), { target: { value: '20' } });
    expect(cashTendered.value).toBe('130');

    fireEvent.change(cashTendered, { target: { value: '200' } });
    fireEvent.change(within(checkout).getByLabelText(/Packaging/i), { target: { value: '10' } });
    expect(cashTendered.value).toBe('200');
  });

  it('clears conflicting selectedTable on moveOrMerge when no open order is loaded and preserves unsaved lines on merge into active order', async () => {
    const t1Order = createSettledOrderMock({
      id: 820,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      items: [],
    });
    const t2Order = createSettledOrderMock({
      id: 821,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T2',
      status: 'OPEN',
      invoice_number: null,
      items: [
        {
          id: 970,
          order_id: 821,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          qty: 1,
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          line_total_paise: 10000,
          kot_printed_qty: 1,
          notes: null,
          addons: [],
        },
      ],
    });

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => [t1Order, t2Order]),
      moveOrMergeTable: vi.fn(async (_fromId: number, targetTable: string) =>
        targetTable === 'T3'
          ? { ...t1Order, table_number: 'T3' }
          : { ...t2Order, table_number: 'T2' },
      ),
    });

    render(<App />);
    await loginAsCashier();

    // 1. Select free table T3 (no activeOpenOrder), then move T1 onto T3 -> selectedTable T3 must clear
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    let tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T3\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/T3/);

    fireEvent.click(screen.getByRole('button', { name: /Table T3/i }));
    tableDialog = await screen.findByRole('dialog');
    const moveBtns = within(tableDialog).getAllByRole('button', { name: /Move/i });
    fireEvent.click(moveBtns[0]); // T1 Move
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T3\b/i }));
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenCalledWith(820, 'T3', 2));
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Close table grid/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('active-channel')).not.toHaveTextContent(/T3/);

    // 2. Load T2, add unsaved Cold Coffee, then merge T1 into T2 -> unsaved Cold Coffee stays in cart
    fireEvent.click(screen.getByRole('button', { name: /Tables \(T1–T12\)/i }));
    tableDialog = await screen.findByRole('dialog');
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addDialog = await screen.findByRole('dialog');
    fireEvent.click(within(addDialog).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Table T2/i }));
    tableDialog = await screen.findByRole('dialog');
    const moveBtns2 = within(tableDialog).getAllByRole('button', { name: /Move/i });
    fireEvent.click(moveBtns2[0]); // T1 Move
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenCalledWith(820, 'T2', 2));
    expect(within(screen.getByTestId('cart-panel')).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();
  });
});
