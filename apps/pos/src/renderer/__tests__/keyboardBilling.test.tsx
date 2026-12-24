// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import type { PrinterStatusDto } from '../../shared/posApi';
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
  printer_width_mm: 80,
  gst_enabled: true,
  currency_symbol: 'Rs.',
  logo_path: '',
  receipt_footer: '',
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
    is_veg: true,
    photo_path: null,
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
    is_veg: true,
    photo_path: null,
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
    upsertMenuItemVariant: vi.fn(async () => SAMPLE_ITEMS[0].variants[0]),
    upsertAddon: vi.fn(async () => SAMPLE_ADDONS[0]),
    toggleMenuItemAvailability: vi.fn(async () => undefined),
    uploadMenuPhoto: vi.fn(async () => SAMPLE_ITEMS[0]),
    removeMenuPhoto: vi.fn(async () => SAMPLE_ITEMS[0]),
    getMenuPhotoDataUrl: vi.fn(async () => null),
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
    countRecentOrders: vi.fn(async () => 0),
    saveOpenOrder: vi.fn(async (_input: unknown) => ({
      order: createSettledOrderMock({ status: 'OPEN', invoice_number: null }),
      printResults: [{ label: 'KOT #1', ok: true }],
    })),
    moveOrMergeTable: vi.fn(async () =>
      createSettledOrderMock({ status: 'OPEN', table_number: 'T2' }),
    ),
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
    getOwnerSettings: vi.fn(async () => SAMPLE_SETTINGS),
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
    getBackupStatus: vi.fn(async () => ({
      lastBackupAt: null,
      lastBackupPath: null,
      count: 0,
    })),
    printProforma: vi.fn(async () => [{ label: 'Proforma', ok: true }]),
    reprintBill: vi.fn(async () => [{ label: 'Bill Reprint', ok: true }]),
    reprintKot: vi.fn(async () => [{ label: 'KOT Reprint', ok: true }]),
    reprintCreditNote: vi.fn(async () => [{ label: 'Credit Note', ok: true }]),
    printDailyZReport: vi.fn(async () => [{ label: 'Z-Report', ok: true }]),
    getPrinterStatus: vi.fn(async (): Promise<PrinterStatusDto> => ({
      printerName: 'ATPOS HL-300',
      status: 'READY',
    })),
    testPrint: vi.fn(async () => [
      { label: 'Test Bill', ok: true },
      { label: 'Test KOT', ok: true },
    ]),
    retryPrint: vi.fn(async () => ({ label: 'Retry', ok: true })),
    onPrintOutcome: vi.fn(() => () => undefined),
    retryWhatsappReceipt: vi.fn(async (outboxId: number) => ({
      id: outboxId,
      order_id: 1,
      phone_e164: '+919876543210',
      pdf_path: null,
      status: 'PENDING' as const,
      retry_count: 0,
      next_retry_at: null,
      last_error: null,
      provider_message_id: null,
      created_at: '2026-12-14T10:00:00.000Z',
      sent_at: null,
    })),
    selectFolder: vi.fn(async () => null),
    selectFile: vi.fn(async () => null),
    getUpdateStatus: vi.fn(async () => ({ state: 'unsupported' as const, currentVersion: '0.1.1' })),
    checkForUpdates: vi.fn(async () => ({ state: 'unsupported' as const, currentVersion: '0.1.1' })),
    installUpdate: vi.fn(async () => ({ ok: false, error: 'Unsupported' })),
    ...overrides,
  };

  (window as unknown as { posApi: typeof api }).posApi = api;
  return api;
}

async function loginWithPin(pin: string) {
  for (const digit of pin) {
    fireEvent.keyDown(window, { key: digit });
  }
  fireEvent.keyDown(window, { key: 'Enter' });
  await screen.findByLabelText(/search menu items/i);
  await screen.findByRole('button', { name: /Classic Salted Fries/i });
}

async function openDrawerAndSelect(tabPattern: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: /Open navigation menu/i }));
  const drawer = await screen.findByRole('dialog', { name: /Navigation menu/i });
  fireEvent.click(within(drawer).getByRole('button', { name: tabPattern }));
}

describe('Keyboard-first POS UI (Warm Retro Light)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    try {
      window.localStorage.clear();
    } catch {
      // ignore
    }
  });

  afterEach(() => {
    cleanup();
  });

  it('unlocks via PinLock without hardcoded PIN hints, opens ShortcutsModal, handles F2 search + Enter single-match, Esc clear, and Alt+1..4 channels', async () => {
    installMockPosApi();
    render(<App />);

    expect(screen.getByText(/enter staff pin/i)).toBeInTheDocument();
    expect(screen.queryByText(/1234.*0000/)).not.toBeInTheDocument();
    await loginWithPin('0000');

    // ? opens Keyboard Shortcuts modal, Esc closes it
    fireEvent.click(screen.getByRole('button', { name: /Keyboard shortcuts/i }));
    expect(await screen.findByRole('dialog', { name: /Keyboard Shortcuts/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Keyboard Shortcuts/i })).not.toBeInTheDocument();
    });

    // F2 focuses search input
    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.keyDown(window, { key: 'F2' });
    expect(document.activeElement).toBe(searchInput);

    // Search filters by short code; Esc clears search
    fireEvent.change(searchInput, { target: { value: 'CCF' } });
    expect(screen.getByText('Classic Cold Coffee')).toBeInTheDocument();
    expect(screen.queryByText('Classic Salted Fries')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(searchInput.value).toBe('');
    expect(screen.getByText('Classic Salted Fries')).toBeInTheDocument();

    // Single-match search + Enter adds item directly to cart
    fireEvent.change(searchInput, { target: { value: 'CSF' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(within(screen.getByTestId('cart-panel')).getByText(/Classic Salted Fries/i)).toBeInTheDocument();
    expect(searchInput.value).toBe('');

    // Text | Photo toggle
    const photoBtn = screen.getByRole('button', { name: /^Photo$/i });
    fireEvent.click(photoBtn);
    expect(photoBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /^Text$/i }));

    // Alt+1..4 switch channels
    fireEvent.keyDown(window, { key: '1', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);

    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    fireEvent.keyDown(window, { key: '3', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/swiggy/i);
    expect(screen.getByLabelText(/4-Digit Pickup Code/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '4', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/zomato/i);
  });

  it('supports VariantAddonModal selection, quick kitchen note chips, line discount, and Split Line', async () => {
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    // Click item with variants -> opens VariantAddonModal
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const dialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    expect(within(dialog).getByText(/Large/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Large/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Add Ice Cream Scoop/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Less Spicy/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Add to Order/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Large\)/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText(/Add Ice Cream Scoop/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText(/Less Spicy/i)).toBeInTheDocument();

    // Split Line inside Customize modal duplicates item as a separate cart line
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize Classic Cold Coffee \(Large\)/i }));
    const customizeDialog = await screen.findByRole('dialog', {
      name: /Customize Classic Cold Coffee/i,
    });
    fireEvent.click(within(customizeDialog).getByRole('button', { name: /Split Line/i }));

    const splitNoteDialog = await screen.findByRole('dialog', { name: /Split Line Kitchen Notes/i });
    fireEvent.click(within(splitNoteDialog).getByRole('button', { name: /No Onion/i }));
    fireEvent.click(within(splitNoteDialog).getByRole('button', { name: /Apply/i }));

    expect(within(cartPanel).getAllByText(/Classic Cold Coffee \(Large\)/i)).toHaveLength(2);
    expect(within(cartPanel).getByText(/No Onion/i)).toBeInTheDocument();
  });

  it('calculates Cash change due, supports Card & 2-row Split (Cash + Card), validates Indian phone & clears stale autofill name, and blocks double-Enter settlement', async () => {
    let resolveSettle!: (val: unknown) => void;
    const settlePromise = new Promise((resolve) => {
      resolveSettle = resolve;
    });

    const api = installMockPosApi({
      lookupCustomerByPhone: vi.fn(async (phone: string) =>
        phone === '+919876543210'
          ? {
              id: 1,
              name: 'Asha Rao',
              phone_e164: '+919876543210',
              created_at: '',
              updated_at: '',
            }
          : null,
      ),
      settleOrder: vi.fn(() => settlePromise),
    });

    render(<App />);
    await loginWithPin('0000');

    // Takeaway channel (Alt+2) -> Salted Fries = ₹110
    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    // F8 opens CheckoutModal; Esc closes it; F8 reopens it
    fireEvent.keyDown(window, { key: 'F8' });
    let checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: 'F8' });
    checkout = await screen.findByRole('dialog', { name: /Checkout/i });

    // Cash quick denomination ₹500 -> Change to Return ₹390.00
    fireEvent.click(within(checkout).getByRole('button', { name: /₹500/i }));
    expect(within(checkout).getByTestId('change-due')).toHaveTextContent(/Change to Return/i);
    expect(within(checkout).getByTestId('change-due')).toHaveTextContent(/390\.00/);

    // Negative / under-total cash shows Balance Still Due
    const cashReceivedInput = within(checkout).getByLabelText(/Amount Received/i) as HTMLInputElement;
    fireEvent.change(cashReceivedInput, { target: { value: '50' } });
    expect(within(checkout).getByTestId('change-due')).toHaveTextContent(/Balance Still Due/i);
    expect(within(checkout).getByTestId('change-due')).toHaveTextContent(/60\.00/);

    // Card tab works
    fireEvent.click(within(checkout).getByRole('tab', { name: /Card/i }));
    expect(within(checkout).getByLabelText(/Approval Code/i)).toBeInTheDocument();

    // Switch to Split (Cash + Card)
    fireEvent.click(within(checkout).getByRole('tab', { name: /Split/i }));
    fireEvent.change(within(checkout).getByLabelText(/Second Tender/i), {
      target: { value: 'CARD' },
    });
    const splitAmt1 = within(checkout).getByLabelText(/Amount \(₹\)/i, {
      selector: '#split-amount-1',
    }) as HTMLInputElement;
    const splitAmt2 = within(checkout).getByLabelText(/Amount \(₹\)/i, {
      selector: '#split-amount-2',
    }) as HTMLInputElement;
    fireEvent.change(splitAmt1, { target: { value: '60' } });
    expect(splitAmt2.value).toBe('50');

    // Enter Order Discount -> requires inline Owner PIN (clamped to max, Grand Total = ₹100)
    const discountInput = within(checkout).getByLabelText(/Order Discount/i);
    fireEvent.change(discountInput, { target: { value: '10' } });
    const ownerPinInput = within(checkout).getByLabelText(/Owner PIN/i);
    fireEvent.change(ownerPinInput, { target: { value: '1234' } });

    fireEvent.change(splitAmt1, { target: { value: '60' } });
    expect(splitAmt2.value).toBe('40');

    // Customer phone autofill + stale customerName cleared on phone change + invalid phone blocked
    const phoneInput = within(checkout).getByLabelText(/Customer Phone/i);
    const custNameInput = within(checkout).getByLabelText(/Customer Name/i) as HTMLInputElement;
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    await waitFor(() => {
      expect(custNameInput.value).toBe('Asha Rao');
    });

    // Editing phone to invalid 9-digit number clears auto-filled name and blocks settlement
    fireEvent.change(phoneInput, { target: { value: '12345' } });
    expect(custNameInput.value).toBe('');

    const settleBtn = within(checkout).getByRole('button', { name: /Confirm & Print/i });
    fireEvent.click(settleBtn);
    expect(await within(checkout).findByText(/10-digit Indian mobile/i)).toBeInTheDocument();
    expect(api.settleOrder).not.toHaveBeenCalled();

    // Clear phone to settle cleanly & verify double-submit lock
    fireEvent.change(phoneInput, { target: { value: '' } });
    fireEvent.click(settleBtn);
    fireEvent.keyDown(checkout, { key: 'Enter' });
    fireEvent.click(settleBtn);

    expect(api.settleOrder).toHaveBeenCalledTimes(1);
    expect(api.settleOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        payments: [
          { method: 'CASH', amountPaise: 6000, cashTenderedPaise: 6000 },
          { method: 'CARD', amountPaise: 4000, reference: null },
        ],
      }),
    );

    resolveSettle({
      result: { order: createSettledOrderMock(), kots: [], outboxItem: null },
      printResults: [
        {
          label: 'Bill RC/26-27/0001',
          ok: false,
          timedOut: true,
          error: 'Printer offline',
          rawBase64: 'AQID',
        },
      ],
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const retryBtn = await screen.findByRole('button', { name: /Retry Print/i });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(api.retryPrint).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores Alt+1..4 global shortcuts while CheckoutModal is open and does not settle on Enter from Cancel button', async () => {
    const api = installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    fireEvent.keyDown(window, { key: 'F8' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });

    // Alt+1 must be ignored while modal is open
    fireEvent.keyDown(window, { key: '1', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    // Pressing Enter while Cancel button is focused must NOT call settleOrder
    const cancelBtn = within(checkout).getByRole('button', { name: /^Cancel$/i });
    cancelBtn.focus();
    fireEvent.keyDown(cancelBtn, { key: 'Enter' });
    expect(api.settleOrder).not.toHaveBeenCalled();
  });

  it('does not re-prompt Owner PIN when lowering an already-approved non-zero discount', async () => {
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
          discount_paise: 0,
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
    await loginWithPin('0000');

    // Load T1 open order via TableGridModal
    fireEvent.click(screen.getByTestId('active-channel'));
    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Initial discount 20 is already approved -> no Owner PIN prompt yet
    fireEvent.keyDown(window, { key: 'F8' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    expect(within(checkout).queryByLabelText(/Owner PIN/i)).not.toBeInTheDocument();

    // Lowering discount from 20 to 10 does not re-prompt Owner PIN (UI-3)
    fireEvent.change(within(checkout).getByLabelText(/Order Discount/i), {
      target: { value: '10' },
    });
    expect(within(checkout).queryByLabelText(/Owner PIN/i)).not.toBeInTheDocument();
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
          discount_paise: 0,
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
          discount_paise: 0,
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
    await loginWithPin('0000');

    fireEvent.click(screen.getByTestId('active-channel'));
    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const cartPanel = screen.getByTestId('cart-panel');
    const customizeBtns = within(cartPanel).getAllByRole('button', { name: /Customize/i });
    expect(customizeBtns).toHaveLength(2);

    // 1. Printed line (index 1): variant & add-ons disabled, qty min locked
    fireEvent.click(customizeBtns[1]);
    let dialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    expect(within(dialog).getByRole('button', { name: /Large/i })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /Add Ice Cream Scoop/i })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /Decrease quantity/i })).toBeDisabled();
    expect(within(dialog).getByText(/Cancel KOT Owner-PIN/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Cancel$/i }));

    // 2. Unprinted line (index 0): changing variant drops orderItemId on saveOpenOrder
    fireEvent.click(customizeBtns[0]);
    dialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    const largeBtn = within(dialog).getByRole('button', { name: /Large/i });
    expect(largeBtn).not.toBeDisabled();
    fireEvent.click(largeBtn);
    fireEvent.click(within(dialog).getByRole('button', { name: /Update Line/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Hold$/i }));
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

  it('blocks Alt+1..4, F8, and Esc shortcuts on PosBilling while App OwnerPinModal is open', async () => {
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'CSF' } });

    // Open App.tsx's OwnerPinModal by choosing Settings in the drawer as Cashier
    await openDrawerAndSelect(/^Settings$/i);
    const ownerDialog = await screen.findByRole('dialog', { name: /Owner Authorization Required/i });
    expect(ownerDialog).toBeInTheDocument();

    // Shortcuts must NOT leak to PosBilling behind OwnerPinModal
    fireEvent.keyDown(window, { key: '1', altKey: true });
    fireEvent.keyDown(window, { key: '3', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);

    fireEvent.keyDown(window, { key: 'F8' });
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
    await loginWithPin('1234');

    await openDrawerAndSelect(/^Settings$/i);
    fireEvent.click(await screen.findByRole('tab', { name: /Menu Import & Photos/i }));

    fireEvent.click(screen.getByRole('button', { name: /Import Menu JSON \/ CSV/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/invalid menu json/i);
    expect(screen.queryByRole('dialog', { name: /Authorize Menu Import/i })).not.toBeInTheDocument();
    expect(api.importMenuFromJson).not.toHaveBeenCalled();

    // Switch to ATPOS Printer & Status tab -> async IPC error on Test Print surfaces in error banner
    fireEvent.click(screen.getByRole('tab', { name: /ATPOS Printer & Status/i }));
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
        cardTotalPaise: 0,
        swiggyOrderCount: 0,
        swiggyTotalPaise: 0,
        zomatoOrderCount: 0,
        zomatoTotalPaise: 0,
        aggregatorPayoutTotalPaise: 0,
        voidedCount: 0,
        creditNoteTotalPaise: 0,
        directCreditNoteTotalPaise: 0,
        aggregatorCreditNoteTotalPaise: 0,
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
    await loginWithPin('1234');

    // 1. TableGridModal Proforma error
    fireEvent.click(screen.getByTestId('active-channel'));
    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^Proforma$/i }));
    expect(await within(tableDialog).findByRole('alert')).toHaveTextContent(
      /Proforma printer offline/i,
    );
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Close table grid/i }));

    // 2. OrdersHistory Slide-Over Reprint error
    await openDrawerAndSelect(/^Orders$/i);
    const orderRow = await screen.findByText('RC/26-27/0099');
    fireEvent.click(orderRow);
    const detailsPanel = await screen.findByRole('complementary', { name: /Order Details/i });
    fireEvent.click(within(detailsPanel).getByRole('button', { name: /Reprint \(DUPLICATE\)/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Reprint IPC failed/i);

    // 3. ReportsView Export CSV error
    await openDrawerAndSelect(/^Reports$/i);
    const exportBtn = await screen.findByRole('button', { name: /Export CSV/i });
    fireEvent.click(exportBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent(/CSV disk full/i);

    // 4. InventoryView Raw Stock Edit disables Current Qty & shows audit-trail guidance
    await openDrawerAndSelect(/^Inventory$/i);
    fireEvent.click(screen.getByRole('tab', { name: /Raw Stock & Valuation/i }));
    const editBtn = await screen.findByRole('button', { name: /^Edit$/i });
    fireEvent.click(editBtn);
    const invDialog = await screen.findByRole('dialog', { name: /Stock Item Catalog/i });
    expect(within(invDialog).getByDisplayValue('24')).toBeDisabled();
    expect(
      within(invDialog).getByText(/Use Purchase \/ Wastage \/ Adjustment to change stock qty/i),
    ).toBeInTheDocument();
  });

  it('gates PosBilling global Alt+1..4, F8, Esc shortcuts when isActiveTab is false', () => {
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

    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(searchInput.value).toBe('CSF');

    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F8' });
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

    fireEvent.keyDown(window, { key: '2', altKey: true });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/takeaway/i);
  });

  it('focuses CheckoutModal on mount, blurs search on modal open, and settles cleanly on F8 then Enter without triggering search', async () => {
    const api = installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.keyDown(window, { key: 'F2' });
    expect(document.activeElement).toBe(searchInput);
    fireEvent.change(searchInput, { target: { value: 'CCF' } });

    fireEvent.keyDown(window, { key: 'F8' });
    const checkoutDialog = await screen.findByRole('dialog', { name: /Checkout/i });
    const cashInput = within(checkoutDialog).getByLabelText(/Amount Received/i);
    expect(document.activeElement).toBe(cashInput);

    // Search input Enter guard ignores Enter while modal is open
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(
      screen.queryByRole('dialog', { name: /Customize Classic Cold Coffee/i }),
    ).not.toBeInTheDocument();

    // Pressing Enter on window settles CheckoutModal cleanly
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => {
      expect(api.settleOrder).toHaveBeenCalledTimes(1);
    });
  });

  it('holds Takeaway with skipKot: true, exposes Held (N) popover, and loads held takeaway orders', async () => {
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
          discount_paise: 0,
          line_total_paise: 11000,
          kot_printed_qty: 0,
          notes: null,
          addons: [],
        },
      ],
    });

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => [heldTakeaway]),
    });
    render(<App />);
    await loginWithPin('0000');

    // Switch to Takeaway (Alt+2), verify Held (1) popover loads Token #7
    fireEvent.keyDown(window, { key: '2', altKey: true });
    const heldBtn = screen.getByRole('button', { name: /Held \(1\)/i });
    fireEvent.click(heldBtn);

    const heldDialog = await screen.findByRole('dialog', { name: /Held Takeaway Orders/i });
    fireEvent.click(within(heldDialog).getByRole('button', { name: /Token #7/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Held Takeaway Orders/i })).not.toBeInTheDocument();
    });
    expect(within(screen.getByTestId('cart-panel')).getByText(/Token #7/i)).toBeInTheDocument();

    // Holding in Takeaway sends skipKot: true
    fireEvent.click(within(screen.getByTestId('cart-panel')).getByRole('button', { name: /^Hold$/i }));
    await waitFor(() => {
      expect(api.saveOpenOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'TAKEAWAY',
          skipKot: true,
        }),
      );
    });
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
          discount_paise: 0,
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

    render(<App />);
    await loginWithPin('0000');

    // Load T1
    fireEvent.click(screen.getByTestId('active-channel'));
    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText('Discount')).toBeInTheDocument();

    // Kitchen notes are locked on KOT-printed line
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize/i }));
    const customDialog = await screen.findByRole('dialog', { name: /Customize Classic Salted Fries/i });
    expect(document.activeElement).toBe(customDialog);
    expect(
      within(customDialog).getByText(/Notes locked after KOT print — use Split Line for new items/i),
    ).toBeInTheDocument();
    expect(within(customDialog).getByLabelText(/Custom kitchen note/i)).toBeDisabled();
    expect(within(customDialog).getByRole('button', { name: /Less Spicy/i })).toBeDisabled();
    fireEvent.click(within(customDialog).getByRole('button', { name: /Update Line/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Add an unsaved line (Classic Cold Coffee Regular)
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addDialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(addDialog).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Cancel 1 qty of printed Classic Salted Fries -> unsaved Classic Cold Coffee remains in cart
    fireEvent.click(
      within(cartPanel).getByRole('button', { name: /Decrease quantity of Classic Salted Fries/i }),
    );
    const cancelDialog = await screen.findByRole('dialog', { name: /Cancel KOT Item/i });
    fireEvent.change(within(cancelDialog).getByLabelText(/Cancellation Reason/i), {
      target: { value: 'Guest reduced' },
    });
    fireEvent.change(within(cancelDialog).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(cancelDialog).getByRole('button', { name: /Approve & Print Cancel KOT/i }));

    await waitFor(() => expect(api.cancelKotItem).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();

    // Switching channel with unsaved line prompts in-app ConfirmModal; cancelling keeps cart & channel
    fireEvent.keyDown(window, { key: '2', altKey: true });
    const confirmDialog = await screen.findByRole('dialog', { name: /Discard unsaved changes\?/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Keep Working/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Discard unsaved changes\?/i })).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/dine-in/i);
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();
  });

  it('locks CheckoutModal close/Esc while submitting, prevents F8 while holdingOrder, and clears cart even if refresh fails', async () => {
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
    await loginWithPin('0000');

    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));

    const holdBtn = screen.getByRole('button', { name: /^Hold$/i });
    const confirmBtn = screen.getByRole('button', { name: /^Confirm Order$/i });
    fireEvent.click(holdBtn);
    fireEvent.click(holdBtn);
    expect(api.saveOpenOrder).toHaveBeenCalledTimes(1);
    expect(confirmBtn).toBeDisabled();

    fireEvent.keyDown(window, { key: 'F8' });
    expect(screen.queryByRole('dialog', { name: /Checkout/i })).not.toBeInTheDocument();

    api.getOpenOrders.mockRejectedValueOnce(new Error('Refresh failed'));
    resolveHold({
      order: createSettledOrderMock({ id: 999, status: 'OPEN', invoice_number: null, daily_token: 9 }),
      printResults: [],
    });

    await waitFor(() => {
      expect(
        within(screen.getByTestId('cart-panel')).queryByText(/Classic Salted Fries/i),
      ).not.toBeInTheDocument();
    });

    // Test CheckoutModal submitting lock + refresh failure on settle
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F8' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    fireEvent.click(within(checkout).getByRole('button', { name: /Confirm & Print/i }));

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
    expect(
      within(screen.getByTestId('cart-panel')).queryByText(/Classic Salted Fries/i),
    ).not.toBeInTheDocument();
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
      is_veg: false,
      photo_path: null,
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
    await loginWithPin('0000');

    expect(screen.getByRole('button', { name: /Broken Variant Item/i })).toBeDisabled();

    // Swiggy pickup code & packaging reset on channel switch
    fireEvent.keyDown(window, { key: '3', altKey: true });
    const riderInput = screen.getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement;
    const pkgInput = screen.getByLabelText(/Packaging \(₹\)/i) as HTMLInputElement;
    fireEvent.change(riderInput, { target: { value: '1234' } });
    fireEvent.change(pkgInput, { target: { value: '25' } });
    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.keyDown(window, { key: '3', altKey: true });
    expect((screen.getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Packaging \(₹\)/i) as HTMLInputElement).value).toBe('0');

    // Split Line Cancel does NOT insert duplicate line
    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    const cartPanel = screen.getByTestId('cart-panel');
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize Classic Salted Fries/i }));
    const customDialog = await screen.findByRole('dialog', { name: /Customize Classic Salted Fries/i });
    fireEvent.click(within(customDialog).getByRole('button', { name: /Split Line/i }));
    const splitDialog = await screen.findByRole('dialog', { name: /Split Line Kitchen Notes/i });
    fireEvent.click(within(splitDialog).getByRole('button', { name: /Cancel/i }));
    expect(within(cartPanel).getAllByText(/Classic Salted Fries/i)).toHaveLength(1);

    // CheckoutModal cashTendered syncs with packaging until edited
    fireEvent.keyDown(window, { key: 'F8' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    const cashTendered = within(checkout).getByLabelText(/Amount Received/i) as HTMLInputElement;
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
          discount_paise: 0,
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
    await loginWithPin('0000');

    // 1. Select free table T3 (no activeOpenOrder), then move T1 onto T3 -> selectedTable T3 clears
    fireEvent.click(screen.getByTestId('active-channel'));
    let tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T3\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T3/);

    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    const moveBtns = within(tableDialog).getAllByRole('button', { name: /^Move$/i });
    fireEvent.click(moveBtns[0]);
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T3\b/i }));
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenCalledWith(820, 'T3', 2));
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Close table grid/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('active-channel')).not.toHaveTextContent(/T3/);

    // 2. Load T2, add unsaved Cold Coffee, then merge T1 into T2 -> unsaved Cold Coffee stays in cart
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addDialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(addDialog).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    const moveBtns2 = within(tableDialog).getAllByRole('button', { name: /^Move$/i });
    fireEvent.click(moveBtns2[0]);
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    const mergeConfirm = await within(tableDialog).findByRole('button', { name: /Confirm Merge/i });
    fireEvent.click(mergeConfirm);
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenCalledWith(820, 'T2', 2));
    expect(within(screen.getByTestId('cart-panel')).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();
  });

  it('opens/closes OrdersHistory Slide-Over panel with Esc, hides Reprint Bill on CANCELLED #id, and triggers retryWhatsappReceipt', async () => {
    const failedOrder = {
      ...createSettledOrderMock({ id: 901, invoice_number: 'RC/26-27/0901' }),
      creditNote: null,
      kots: [],
      whatsappOutbox: {
        id: 77,
        order_id: 901,
        phone_e164: '+919876543210',
        pdf_path: null,
        status: 'FAILED' as const,
        retry_count: 10,
        next_retry_at: null,
        last_error: 'Relay timeout',
        provider_message_id: null,
        created_at: '2026-12-14T10:00:00.000Z',
        sent_at: null,
      },
    };
    const cancelledOrder = {
      ...createSettledOrderMock({
        id: 902,
        status: 'CANCELLED',
        invoice_number: null,
        total_paise: 0,
      }),
      creditNote: null,
      kots: [],
      whatsappOutbox: null,
    };

    const api = installMockPosApi({
      listRecentOrders: vi.fn(async () => [failedOrder, cancelledOrder]),
    });

    render(<App />);
    await loginWithPin('0000');

    await openDrawerAndSelect(/^Orders$/i);
    expect(await screen.findByText('WA: FAILED')).toBeInTheDocument();
    expect(screen.getByText('CANCELLED #902')).toBeInTheDocument();

    // Open Slide-Over for failedOrder -> Retry WA works, Esc closes panel
    fireEvent.click(screen.getByText('RC/26-27/0901'));
    let detailsPanel = await screen.findByRole('complementary', { name: /Order Details/i });
    expect(within(detailsPanel).getByRole('button', { name: /Reprint \(DUPLICATE\)/i })).toBeInTheDocument();
    fireEvent.click(within(detailsPanel).getByRole('button', { name: /Retry WA/i }));
    await waitFor(() => expect(api.retryWhatsappReceipt).toHaveBeenCalledWith(77));

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: /Order Details/i })).not.toBeInTheDocument();
    });

    // Open Slide-Over for CANCELLED #902 -> NO Reprint (DUPLICATE) button
    fireEvent.click(screen.getByText('CANCELLED #902'));
    detailsPanel = await screen.findByRole('complementary', { name: /Order Details/i });
    expect(
      within(detailsPanel).queryByRole('button', { name: /Reprint \(DUPLICATE\)/i }),
    ).not.toBeInTheDocument();
  });

  it('validates PinLock <4 digits on click, supports paste, and humanizes IPC auth errors', async () => {
    const api = installMockPosApi({
      verifyPin: vi
        .fn()
        .mockRejectedValueOnce(new Error("Error invoking remote method 'auth:verifyPin': Error: INVALID_PIN"))
        .mockResolvedValueOnce({ staffId: 2, name: 'Cashier', role: 'CASHIER' }),
    });

    render(<App />);

    // Clicking Unlock POS with <4 digits shows inline validation
    fireEvent.click(screen.getByRole('button', { name: /Unlock POS/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter 4 digits\./i);

    // Pasting into Staff PIN input populates digits and humanizes IPC error
    const pinInput = screen.getByLabelText(/Staff PIN/i);
    fireEvent.paste(pinInput, {
      clipboardData: { getData: () => '9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Unlock POS/i }));
    const errAlert = await screen.findByRole('alert');
    expect(errAlert).toHaveTextContent(/Incorrect staff PIN/i);
    expect(errAlert.textContent).not.toMatch(/Error invoking remote method|INVALID_PIN/);

    // Paste valid PIN and unlock
    fireEvent.paste(pinInput, {
      clipboardData: { getData: () => '0000' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Unlock POS/i }));
    await screen.findByLabelText(/search menu items/i);
    expect(api.verifyPin).toHaveBeenCalledTimes(2);
  });

  it('shows startup loading state without empty-category flash and retries failed bootstrap load', async () => {
    let resolveSecondCatalog!: (data: {
      categories: Category[];
      items: MockMenuItem[];
      addons: Addon[];
    }) => void;
    const secondCatalogPromise = new Promise<{
      categories: Category[];
      items: MockMenuItem[];
      addons: Addon[];
    }>((resolve) => {
      resolveSecondCatalog = resolve;
    });

    const api = installMockPosApi({
      getCatalog: vi
        .fn()
        .mockRejectedValueOnce(new Error("Error invoking remote method 'catalog:get': Error: Database locked"))
        .mockImplementationOnce(() => secondCatalogPromise),
    });

    render(<App />);
    for (const digit of '0000') {
      fireEvent.keyDown(window, { key: digit });
    }
    fireEvent.keyDown(window, { key: 'Enter' });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Database locked/i);
    expect(alert.textContent).not.toMatch(/Error invoking remote method/);

    // Click Retry -> shows loading state instead of "No menu items in this category."
    fireEvent.click(within(alert).getByRole('button', { name: /^Retry$/i }));
    expect(await screen.findByText(/Loading menu\.\.\./i)).toBeInTheDocument();
    expect(screen.queryByText(/No menu items in this category\./i)).not.toBeInTheDocument();

    resolveSecondCatalog({
      categories: SAMPLE_CATEGORIES,
      items: SAMPLE_ITEMS,
      addons: SAMPLE_ADDONS,
    });
    await screen.findByRole('button', { name: /Classic Salted Fries/i });
    expect(api.getCatalog).toHaveBeenCalledTimes(2);
  });

  it('confirms Clear cart and Lock POS with unsaved draft via ConfirmModal, and opens ShortcutsModal on ? outside inputs', async () => {
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    // ? inside search input does NOT open ShortcutsModal; ? outside opens it
    const searchInput = screen.getByLabelText(/search menu items/i);
    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: '?' });
    expect(screen.queryByRole('dialog', { name: /Keyboard Shortcuts/i })).not.toBeInTheDocument();

    searchInput.blur();
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: /Keyboard Shortcuts/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Keyboard Shortcuts/i })).not.toBeInTheDocument();
    });

    // Add item -> Clear prompts ConfirmModal
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    const cartPanel = screen.getByTestId('cart-panel');
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    let confirmDialog = await screen.findByRole('dialog', { name: /Clear current bill\?/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Keep Items/i }));
    expect(within(cartPanel).getByText(/Classic Salted Fries/i)).toBeInTheDocument();

    // Lock with unsaved draft prompts ConfirmModal; Keep Working keeps session, Lock & Discard resets to PinLock
    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    confirmDialog = await screen.findByRole('dialog', { name: /Discard unsaved bill & lock\?/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Keep Working/i }));
    expect(screen.getByTestId('cart-panel')).toBeInTheDocument();

    // Clear cart confirm empties cart
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    confirmDialog = await screen.findByRole('dialog', { name: /Clear current bill\?/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Clear Bill/i }));
    expect(within(cartPanel).queryByText(/Classic Salted Fries/i)).not.toBeInTheDocument();

    // Re-add item and confirm Lock & Discard Draft
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    confirmDialog = await screen.findByRole('dialog', { name: /Discard unsaved bill & lock\?/i });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Lock & Discard Draft/i }));
    expect(await screen.findByText(/Enter Staff PIN/i)).toBeInTheDocument();
  });

  it('distinguishes empty catalog vs 0 search matches without duplicate Clear search buttons, exposes sr-only veg status, and sanitizes decimal packaging input', async () => {
    // 1. Empty catalog shows onboarding copy + Open Settings & Menu CTA
    installMockPosApi({
      getCatalog: vi.fn(async () => ({ categories: [], items: [], addons: [] })),
    });
    render(<App />);
    for (const digit of '1234') {
      fireEvent.keyDown(window, { key: digit });
    }
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText(/Your menu catalog is empty\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open Settings & Menu/i })).toBeInTheDocument();

    cleanup();

    // 2. Non-empty catalog: sr-only veg indicator, single Clear search button, decimal #agg-packaging
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    const friesTile = screen.getByRole('button', { name: /Classic Salted Fries/i });
    expect(within(friesTile).getByText('Vegetarian')).toBeInTheDocument();

    const searchInput = screen.getByLabelText(/search menu items/i);
    fireEvent.change(searchInput, { target: { value: 'zzzzz' } });
    expect(screen.getAllByRole('button', { name: /Clear search/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /View all items/i }));
    expect(screen.getByRole('button', { name: /Classic Salted Fries/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '3', altKey: true });
    const pkgInput = screen.getByLabelText(/Packaging \(₹\)/i) as HTMLInputElement;
    expect(pkgInput.type).toBe('text');
    expect(pkgInput.inputMode).toBe('decimal');
    fireEvent.change(pkgInput, { target: { value: '12.50abc' } });
    expect(pkgInput.value).toBe('12.50');
  });

  it('caps visible failed print alerts to 3 with role=alert and gives clear CheckoutModal validation and humanized errors', async () => {
    installMockPosApi({
      saveOpenOrder: vi.fn(async () => ({
        order: createSettledOrderMock({ status: 'OPEN', invoice_number: null, daily_token: 4 }),
        printResults: [
          { label: 'KOT #1', ok: false, error: 'Spooler 1' },
          { label: 'KOT #2', ok: false, error: 'Spooler 2' },
          { label: 'KOT #3', ok: false, error: 'Spooler 3' },
          { label: 'KOT #4', ok: false, error: 'Spooler 4' },
          { label: 'KOT #5', ok: false, error: 'Spooler 5' },
        ],
      })),
      settleOrder: vi.fn(async () => {
        throw new Error("Error invoking remote method 'orders:settle': Error: INVALID_OWNER_PIN");
      }),
    });

    render(<App />);
    await loginWithPin('0000');

    // Trigger 5 failed print toasts -> max 3 visible alerts + "+2 more failed prints"
    fireEvent.keyDown(window, { key: '2', altKey: true });
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.click(within(screen.getByTestId('cart-panel')).getByRole('button', { name: /^Hold$/i }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts).toHaveLength(3);
    });
    expect(screen.getByText(/\+2 more failed prints/i)).toBeInTheDocument();
    expect(screen.queryByText(/Print Failed: KOT #1/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Print Failed: KOT #5/i)).toBeInTheDocument();

    // CheckoutModal: cash underpayment & missing/invalid Owner PIN feedback
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F8' });
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });

    fireEvent.change(within(checkout).getByLabelText(/Amount Received/i), { target: { value: '20' } });
    fireEvent.click(within(checkout).getByRole('button', { name: /Confirm & Print/i }));
    expect(await within(checkout).findByRole('alert')).toHaveTextContent(
      /Amount received must cover Total Payable/i,
    );

    fireEvent.click(within(checkout).getByRole('button', { name: /Exact/i }));
    fireEvent.change(within(checkout).getByLabelText(/Order Discount/i), { target: { value: '10' } });
    fireEvent.click(within(checkout).getByRole('button', { name: /Confirm & Print/i }));
    expect(await within(checkout).findByRole('alert')).toHaveTextContent(
      /Owner PIN is required to approve a discount/i,
    );

    fireEvent.change(within(checkout).getByLabelText(/Owner PIN/i), { target: { value: '9999' } });
    fireEvent.click(within(checkout).getByRole('button', { name: /Confirm & Print/i }));
    const settleErr = await within(checkout).findByRole('alert');
    expect(settleErr).toHaveTextContent(/Incorrect Owner PIN/i);
    expect(settleErr.textContent).not.toMatch(/INVALID_OWNER_PIN|Error invoking remote method/);
  });

  it('shows app version badge and renders header Update Ready pill only for Owner (never Cashier)', async () => {
    const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.9';
    const api = installMockPosApi({
      verifyPin: vi.fn(async (pin: string) =>
        pin === '1234'
          ? { staffId: 1, name: 'Owner', role: 'OWNER' as const }
          : { staffId: 2, name: 'Cashier', role: 'CASHIER' as const },
      ),
      getUpdateStatus: vi.fn(async () => ({
        state: 'downloaded' as const,
        currentVersion: appVersion,
        availableVersion: '9.9.9',
        progressPercent: 100,
      })),
    });

    render(<App />);
    expect(screen.getByText(`v${appVersion}`)).toBeInTheDocument();

    // Cashier login: sees version badge, never calls getUpdateStatus or sees Update Ready pill
    await loginWithPin('0000');
    expect(await screen.findByText(`v${appVersion}`)).toBeInTheDocument();
    expect(api.getUpdateStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Update v9\.9\.9 Ready/i })).not.toBeInTheDocument();

    // Lock and unlock as Owner: sees Update Ready pill and clicking it opens Backups -> App Updates
    fireEvent.click(screen.getByRole('button', { name: /Lock/i }));
    await loginWithPin('1234');
    const pill = await screen.findByRole('button', { name: /Update v9\.9\.9 Ready/i });
    expect(api.getUpdateStatus).toHaveBeenCalledWith('1234');

    fireEvent.click(pill);
    expect(await screen.findByText('App Updates')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Restart & Install Update/i })).toBeInTheDocument();
  });

  it('clears search when clicking a category tab and resets category pill to All when typing a search query', async () => {
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    const allTab = screen.getByRole('tab', { name: /^All$/i });
    const friesCategoryTab = screen.getByRole('tab', { name: /Quick Bites & Fries/i });

    // Select a specific category first
    fireEvent.click(friesCategoryTab);
    expect(friesCategoryTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /Classic Salted Fries/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Classic Cold Coffee/i })).not.toBeInTheDocument();

    // Typing a global search query switches active category pill back to All and shows search matches
    fireEvent.change(searchInput, { target: { value: 'coffee' } });
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(friesCategoryTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('button', { name: /Classic Cold Coffee/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Classic Salted Fries/i })).not.toBeInTheDocument();

    // Clicking a category tab clears search and displays that category's items
    fireEvent.click(friesCategoryTab);
    expect(searchInput.value).toBe('');
    expect(friesCategoryTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /Classic Salted Fries/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Classic Cold Coffee/i })).not.toBeInTheDocument();

    // Searching again then clicking All clears search and displays all items
    fireEvent.change(searchInput, { target: { value: 'fries' } });
    expect(screen.queryByRole('button', { name: /Classic Cold Coffee/i })).not.toBeInTheDocument();
    fireEvent.click(allTab);
    expect(searchInput.value).toBe('');
    expect(screen.getByRole('button', { name: /Classic Cold Coffee/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Classic Salted Fries/i })).toBeInTheDocument();
  });

  it('disables and blocks cart + increment when an item becomes Sold Out while keeping - active, and guards VariantAddonModal', () => {
    installMockPosApi();
    const { rerender } = render(
      <PosBilling
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={{ categories: SAMPLE_CATEGORIES, items: SAMPLE_ITEMS, addons: SAMPLE_ADDONS }}
        settings={SAMPLE_SETTINGS}
        openOrders={[]}
        onRefreshOpenOrders={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    // Add Classic Salted Fries and increment once while available -> qty 2
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    const cartPanel = screen.getByTestId('cart-panel');
    const incBtn = within(cartPanel).getByRole('button', {
      name: /Increase quantity of Classic Salted Fries/i,
    });
    expect(incBtn).not.toBeDisabled();
    fireEvent.click(incBtn);
    expect(within(cartPanel).getByText('2')).toBeInTheDocument();

    // Catalog updates so Classic Salted Fries becomes Sold Out
    const soldOutItems = SAMPLE_ITEMS.map((it) =>
      it.id === 20 ? { ...it, is_available: false } : it,
    );
    rerender(
      <PosBilling
        session={{ staffId: 2, name: 'Cashier', role: 'CASHIER' }}
        catalog={{ categories: SAMPLE_CATEGORIES, items: soldOutItems, addons: SAMPLE_ADDONS }}
        settings={SAMPLE_SETTINGS}
        openOrders={[]}
        onRefreshOpenOrders={vi.fn(async () => undefined)}
        onPrintResults={vi.fn()}
        onStatusMessage={vi.fn()}
      />,
    );

    const blockedIncBtn = within(cartPanel).getByRole('button', {
      name: /Classic Salted Fries is sold out or unavailable/i,
    });
    expect(blockedIncBtn).toBeDisabled();
    fireEvent.click(blockedIncBtn);
    expect(within(cartPanel).getByText('2')).toBeInTheDocument();

    // Opening VariantAddonModal on sold-out item blocks + and Update Line
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize Classic Salted Fries/i }));
    const modal = screen.getByRole('dialog', { name: /Customize Classic Salted Fries/i });
    expect(within(modal).getByRole('button', { name: /Increase quantity/i })).toBeDisabled();
    expect(within(modal).getByRole('button', { name: /Update Line/i })).toBeDisabled();
    fireEvent.click(within(modal).getByRole('button', { name: /^Cancel$/i }));

    // Decrement (-) remains active so cashier can reduce or remove sold-out line
    const decBtn = within(cartPanel).getByRole('button', {
      name: /Decrease quantity of Classic Salted Fries/i,
    });
    expect(decBtn).not.toBeDisabled();
    fireEvent.click(decBtn);
    expect(within(cartPanel).getByText('1')).toBeInTheDocument();
  });

  it('traps Tab and Shift+Tab inside VariantAddonModal and restores focus on close', async () => {
    installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    const coffeeTile = screen.getByRole('button', { name: /Classic Cold Coffee/i });
    coffeeTile.focus();
    fireEvent.click(coffeeTile);

    const dialog = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    expect(document.activeElement).toBe(dialog);

    const closeBtn = within(dialog).getByRole('button', { name: /Close customize modal/i });
    const confirmBtn = within(dialog).getByRole('button', { name: /Add to Order/i });

    // Tab from dialog container moves to first focusable element
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab from first element wraps to last focusable element
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirmBtn);

    // Tab from last element wraps back to first focusable element
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Customize Classic Cold Coffee/i })).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(coffeeTile);
  });

  it('auto-holds on Hold (F4) without table, auto-opens Checkout on Confirm (F8) without Pay-First, and confirms dropping unheld table on channel switch', async () => {
    const api = installMockPosApi();
    render(<App />);
    await loginWithPin('0000');

    // 1. Add item in Dine-In without table, click Hold (F4) -> picking T4 immediately saves T4 tab & sends KOT
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F4' });
    let tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    expect(within(tableDialog).queryByRole('button', { name: /Pay-First/i })).not.toBeInTheDocument();
    expect(within(tableDialog).getByText(/hold order & send KOT/i)).toBeInTheDocument();

    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T4\b/i }));
    await waitFor(() => expect(api.saveOpenOrder).toHaveBeenCalledTimes(1));
    expect(api.saveOpenOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel: 'DINE_IN', orderMode: 'TABLE_TAB', tableNumber: 'T4' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 2. Add item in Dine-In without table, press Confirm Order (F8) -> picking T5 immediately opens CheckoutModal
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    fireEvent.keyDown(window, { key: 'F8' });
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    expect(within(tableDialog).getByText(/proceed to checkout/i)).toBeInTheDocument();

    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T5\b/i }));
    const checkout = await screen.findByRole('dialog', { name: /Checkout/i });
    expect(within(checkout).getByText(/T5/i)).toBeInTheDocument();
    fireEvent.click(within(checkout).getByRole('button', { name: /Cancel/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 3. T5 is now selected with an item in cart; switching to Takeaway asks to confirm before dropping T5
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T5/);
    fireEvent.click(screen.getByRole('button', { name: /^Takeaway$/i }));
    const confirmClear = await screen.findByRole('dialog', { name: /Clear selected table\?/i });
    fireEvent.click(within(confirmClear).getByRole('button', { name: /Keep Table/i }));
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T5/);

    fireEvent.click(screen.getByRole('button', { name: /^Takeaway$/i }));
    const confirmClear2 = await screen.findByRole('dialog', { name: /Clear selected table\?/i });
    fireEvent.click(within(confirmClear2).getByRole('button', { name: /Clear Table & Switch/i }));
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Takeaway/i);
  });

  it('skips Discard prompt when re-clicking active table, closes TableGridModal before Discard confirm, handles Proforma Owner PIN, merges qty deltas in place, and keeps unsaved items on last KOT cancel', async () => {
    const t1Order = createSettledOrderMock({
      id: 950,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      items: [
        {
          id: 1101,
          order_id: 950,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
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
    });
    const t2Order = createSettledOrderMock({
      id: 951,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T2',
      status: 'OPEN',
      invoice_number: null,
      items: [
        {
          id: 1102,
          order_id: 951,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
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
    });
    const mergedT2Order = {
      ...t2Order,
      items: [
        {
          ...t2Order.items[0],
          qty: 2,
          kot_printed_qty: 2,
          line_total_paise: 20000,
        },
      ],
    };

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => [t1Order, t2Order]),
      moveOrMergeTable: vi.fn(async () => mergedT2Order),
      saveOpenOrder: vi.fn(async () => ({
        order: {
          ...mergedT2Order,
          items: [
            {
              ...mergedT2Order.items[0],
              qty: 4,
              kot_printed_qty: 4,
              discount_paise: 1000,
              line_total_paise: 40000,
            },
          ],
        },
        printResults: [{ label: 'KOT', ok: true }],
      })),
      cancelKotItem: vi.fn(async () => ({
        order: { ...t2Order, status: 'CANCELLED', items: [] },
        cancelKot: { id: 9 },
        printResults: [{ label: 'Cancel KOT', ok: true }],
      })),
    });

    render(<App />);
    await loginWithPin('0000');

    // Load T1, increment Classic Salted Fries (+2 unsaved)
    fireEvent.click(screen.getByTestId('active-channel'));
    let tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const cartPanel = screen.getByTestId('cart-panel');
    const incFries = within(cartPanel).getByRole('button', {
      name: /Increase quantity of Classic Salted Fries/i,
    });
    fireEvent.click(incFries);
    fireEvent.click(incFries);

    // 1. Clicking T1 (already-loaded table) closes TableGridModal without prompting Discard
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(cartPanel).getByText('3')).toBeInTheDocument();

    // 2. Clicking T2 while T1 has unsaved edits closes TableGridModal BEFORE opening ConfirmModal (only 1 dialog open)
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const discardDlg = screen.getByRole('dialog', { name: /Discard unsaved changes\?/i });
    fireEvent.click(within(discardDlg).getByRole('button', { name: /Keep Working/i }));

    // 3. Merging T1 (qty 3, +2 unsaved) into T2 (qty 1) reconciles into 1 single Fries line of qty 4
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getAllByRole('button', { name: /^Move$/i })[0]);
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    fireEvent.click(await within(tableDialog).findByRole('button', { name: /Confirm Merge/i }));
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenCalledWith(950, 'T2', 2));
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Close table grid/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(cartPanel).getAllByText(/Classic Salted Fries/i)).toHaveLength(1);
    expect(within(cartPanel).getByText('4')).toBeInTheDocument();

    // 4. Add a line discount on T2, click Proforma -> Save Tab & Print Proforma -> opens Owner PIN modal
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Customize Classic Salted Fries/i }));
    const customDlg = await screen.findByRole('dialog', { name: /Customize Classic Salted Fries/i });
    fireEvent.change(within(customDlg).getByLabelText(/Line discount rupees/i), { target: { value: '10' } });
    fireEvent.click(within(customDlg).getByRole('button', { name: /Update Line/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Print Proforma Draft Bill/i }));
    fireEvent.click(await within(tableDialog).findByRole('button', { name: /Save Tab & Print Proforma/i }));
    const pinDlg = await screen.findByRole('dialog', { name: /Approve Discount & Print Proforma/i });
    fireEvent.change(within(pinDlg).getByLabelText(/^Owner PIN$/i), { target: { value: '1234' } });
    fireEvent.click(within(pinDlg).getByRole('button', { name: /Approve & Print Proforma/i }));
    await waitFor(() => expect(api.printProforma).toHaveBeenCalledWith(951));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 5. Add a separate unsaved item, then cancel the last printed KOT item -> keeps unsaved item on T2
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addCoffeeDlg = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(addCoffeeDlg).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const decFries = within(cartPanel).getByRole('button', {
      name: /Decrease quantity of Classic Salted Fries/i,
    });
    // Saving in Proforma printed all 4 KOTs, so clicking - once opens Cancel KOT modal
    fireEvent.click(decFries);
    const cancelKotDlg = await screen.findByRole('dialog', { name: /Cancel KOT Item/i });
    fireEvent.change(within(cancelKotDlg).getByLabelText(/Cancellation Reason/i), {
      target: { value: 'Guest changed mind' },
    });
    fireEvent.change(within(cancelKotDlg).getByLabelText(/^Owner PIN$/i), {
      target: { value: '1234' },
    });
    fireEvent.click(within(cancelKotDlg).getByRole('button', { name: /Approve & Print Cancel KOT/i }));
    await waitFor(() => expect(api.cancelKotItem).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T2/);
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();
  });

  it('asks Move vs Start Fresh when tapping a free table with an open Dine-In tab loaded, preserves unsaved edits on Move, keeps modal open on move failure, and starts fresh in one click', async () => {
    const t1Order = createSettledOrderMock({
      id: 960,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      daily_token: 31,
      subtotal_paise: 10000,
      cgst_paise: 250,
      sgst_paise: 250,
      total_paise: 10500,
      items: [
        {
          id: 9601,
          order_id: 960,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          qty: 1,
          kot_printed_qty: 1,
          discount_paise: 0,
          line_total_paise: 10000,
          notes: null,
          addons: [],
        },
      ],
    });
    const movedT2Order = { ...t1Order, table_number: 'T2' };

    let openList = [t1Order];
    const moveMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockResolvedValueOnce(movedT2Order);

    const api = installMockPosApi({
      getOpenOrders: vi.fn(async () => openList),
      moveOrMergeTable: moveMock,
    });

    render(<App />);
    await loginWithPin('0000');

    // Load T1 and add an unsaved item
    fireEvent.click(screen.getByTestId('active-channel'));
    let tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addCoffeeDlg = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(addCoffeeDlg).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Open Tables and tap free table T2 -> prompts Move vs Start Fresh
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    const choiceRegion = await within(tableDialog).findByRole('region', {
      name: /Move or start fresh on table/i,
    });
    expect(choiceRegion).toHaveTextContent(/Move T1 to T2, or start fresh\?/i);

    // Esc dismisses choice banner first without closing TableGridModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      within(tableDialog).queryByRole('region', { name: /Move or start fresh on table/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /Dine-In Tables T1 to T12/i })).toBeInTheDocument();

    // Tap T2 again and click Move T1 -> T2 (fails once -> modal stays open with alert)
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T2\b/i }));
    fireEvent.click(await within(tableDialog).findByRole('button', { name: /Move T1 → T2/i }));
    await waitFor(() => expect(within(tableDialog).getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: /Dine-In Tables T1 to T12/i })).toBeInTheDocument();

    // Retry Move T1 -> T2 (succeeds -> closes modal and keeps unsaved Cold Coffee)
    openList = [movedT2Order];
    fireEvent.click(within(tableDialog).getByRole('button', { name: /Move T1 → T2/i }));
    await waitFor(() => expect(api.moveOrMergeTable).toHaveBeenNthCalledWith(2, 960, 'T2', 2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T2/);
    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText(/Classic Salted Fries/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText(/Classic Cold Coffee \(Regular\)/i)).toBeInTheDocument();

    // Start Fresh on T4 in one click (no second ConfirmModal)
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T4\b/i }));
    fireEvent.click(await within(tableDialog).findByRole('button', { name: /Start Fresh on T4/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T4/);
    expect(within(cartPanel).getByText(/No items in cart yet/i)).toBeInTheDocument();
  });

  it('guards out-of-order getOpenOrders responses and protects activeOpenOrder during pending refresh', async () => {
    const t1Order = createSettledOrderMock({
      id: 970,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      daily_token: 41,
      subtotal_paise: 10000,
      cgst_paise: 250,
      sgst_paise: 250,
      total_paise: 10500,
      items: [
        {
          id: 9701,
          order_id: 970,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          qty: 1,
          kot_printed_qty: 1,
          discount_paise: 0,
          line_total_paise: 10000,
          notes: null,
          addons: [],
        },
      ],
    });
    const t2NewIdOrder = { ...t1Order, id: 971, table_number: 'T2' };

    let resolveSecondRefresh!: (orders: typeof t1Order[]) => void;
    let resolveThirdRefresh!: (orders: typeof t2NewIdOrder[]) => void;
    let resolveFourthRefresh!: (orders: typeof t2NewIdOrder[]) => void;
    let callCount = 0;

    installMockPosApi({
      getOpenOrders: vi.fn(() => {
        callCount += 1;
        if (callCount === 1) return Promise.resolve([t1Order]);
        if (callCount === 2) {
          return new Promise((res) => {
            resolveSecondRefresh = res;
          });
        }
        if (callCount === 3) {
          return new Promise((res) => {
            resolveThirdRefresh = res;
          });
        }
        return new Promise((res) => {
          resolveFourthRefresh = res;
        });
      }),
      moveOrMergeTable: vi.fn(async () => t2NewIdOrder),
      saveOpenOrder: vi.fn(async () => ({
        order: t2NewIdOrder,
        printResults: [{ label: 'KOT', ok: true }],
      })),
    });

    render(<App />);
    await loginWithPin('0000');

    fireEvent.click(screen.getByTestId('active-channel'));
    const tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Move T1 -> T2 returning a brand-new order id (971) while refresh #2 is still pending
    fireEvent.click(screen.getByTestId('active-channel'));
    const dlg = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(dlg).getByRole('button', { name: /^T2\b/i }));
    fireEvent.click(await within(dlg).findByRole('button', { name: /Move T1 → T2/i }));

    await waitFor(() => expect(callCount).toBe(2));
    // Active tab updates to T2 and stays intact even before openOrders contains id 971
    await waitFor(() =>
      expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T2/),
    );
    resolveSecondRefresh([t2NewIdOrder]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Start Hold (#3 pending), Lock POS, Unlock POS (#4 pending) -> #4 resolves first with [t2NewIdOrder], #3 resolves late with []
    fireEvent.click(screen.getByRole('button', { name: /Classic Cold Coffee/i }));
    const addCoffeeDlg = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(addCoffeeDlg).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Hold$/i }));
    await waitFor(() => expect(callCount).toBe(3));

    fireEvent.click(screen.getByRole('button', { name: /^Lock$/i }));
    await loginWithPin('0000');
    await waitFor(() => expect(callCount).toBe(4));

    resolveFourthRefresh([t2NewIdOrder]);
    await Promise.resolve();
    resolveThirdRefresh([]);
    await Promise.resolve();

    // Stale #3 empty array must be ignored by openOrdersSeqRef; T2 remains Running in Tables
    fireEvent.click(screen.getByTestId('active-channel'));
    const reopened = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    expect(within(reopened).getByRole('button', { name: /^T2\b/i })).toHaveTextContent(/Running/i);
  });

  it('loads all Photo-mode images via batched Promise.all without cancellation, blocks same-tick double-Enter, preserves search until Variant confirmation, and returns Esc focus from grid', async () => {
    const itemsWithPhotos = [
      ...SAMPLE_ITEMS.map((item, idx) =>
        idx === 0
          ? { ...item, photo_path: 'retro-media://menu-photos/coffee.png' }
          : { ...item, photo_path: 'retro-media://menu-photos/fries.png' },
      ),
      {
        ...SAMPLE_ITEMS[1],
        id: 30,
        name: 'Fresh Lime Soda',
        short_code: 'FLS',
        photo_path: null,
        sort_order: 3,
      },
    ];

    const getMenuPhotoDataUrl = vi.fn(async (photoPath: string) =>
      photoPath.includes('coffee') ? 'data:image/png;base64,COFFEE1' : 'data:image/png;base64,FRIES1',
    );

    installMockPosApi({
      getCatalog: vi.fn(async () => ({
        categories: [...SAMPLE_CATEGORIES, { id: 99, name: 'Empty Cat', sort_order: 99, is_active: true }],
        items: itemsWithPhotos,
        addons: SAMPLE_ADDONS,
      })),
      getMenuPhotoDataUrl,
    });

    render(<App />);
    await loginWithPin('0000');

    // 1. From price has accessible whitespace ("From ₹140")
    expect(screen.getByRole('button', { name: /Classic Cold Coffee.*From ₹140/i })).toBeInTheDocument();

    // 2. Switching to Photo mode loads BOTH coffee and fries photos without cancelling the 2nd fetch,
    // and keeps equal-height min-h-[168px] placeholder styling for photo-less items.
    fireEvent.click(screen.getByRole('button', { name: /^Photo$/i }));
    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'Classic Cold Coffee' })).toHaveAttribute(
        'src',
        'data:image/png;base64,COFFEE1',
      );
      expect(screen.getByRole('img', { name: 'Classic Salted Fries' })).toHaveAttribute(
        'src',
        'data:image/png;base64,FRIES1',
      );
    });
    expect(screen.getByRole('button', { name: /Fresh Lime Soda/i }).className).toContain('min-h-[168px]');
    fireEvent.click(screen.getByRole('button', { name: /^Text$/i }));

    // 3. Same-tick double-Enter burst adds qty 1 (not 2)
    const searchInput = screen.getByLabelText(/search menu items/i) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'CSF' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByText(/Classic Salted Fries/i)).toBeInTheDocument();
    expect(within(cartPanel).getByText('1')).toBeInTheDocument();
    expect(searchInput.value).toBe('');

    // 4. Enter on unique variant item keeps search text when Cancelled, clears when Added to Order
    fireEvent.change(searchInput, { target: { value: 'CCF' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    const customizeDlg = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(customizeDlg).getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(searchInput.value).toBe('CCF');

    fireEvent.keyDown(searchInput, { key: 'Enter' });
    const customizeDlg2 = await screen.findByRole('dialog', { name: /Customize Classic Cold Coffee/i });
    fireEvent.click(within(customizeDlg2).getByRole('button', { name: /Add to Order/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(searchInput.value).toBe('');
    expect(document.activeElement).toBe(searchInput);

    // 5. Esc from grid tile returns focus cleanly to searchInput (never stranded on tile/gridRef)
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    expect(document.activeElement).not.toBe(searchInput);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(searchInput);

    // 6. Whitespace search inside an empty category displays "No menu items in this category."
    fireEvent.click(screen.getByRole('tab', { name: 'Empty Cat' }));
    fireEvent.change(searchInput, { target: { value: '   ' } });
    expect(screen.getByText('No menu items in this category.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
  });

  it('blocks F2/?/Alt+1..4 behind Held Takeaway Orders popover and deep-links empty catalog Open Settings & Menu to Menu Import & Photos tab', async () => {
    const heldTakeaway = createSettledOrderMock({
      id: 980,
      channel: 'TAKEAWAY',
      order_mode: 'COUNTER_PAY',
      table_number: null,
      status: 'OPEN',
      daily_token: 77,
      invoice_number: null,
    });

    installMockPosApi({
      getCatalog: vi.fn(async () => ({
        categories: [],
        items: [],
        addons: [],
      })),
      getOpenOrders: vi.fn(async () => [heldTakeaway]),
    });

    render(<App />);
    const pinInput = await screen.findByLabelText(/staff pin/i);
    fireEvent.change(pinInput, { target: { value: '1234' } });
    fireEvent.keyDown(window, { key: 'Enter' });

    // Empty catalog -> Open Settings & Menu goes directly to Menu Import & Photos tab
    fireEvent.click(await screen.findByRole('button', { name: /Open Settings & Menu/i }));
    const menuTab = await screen.findByRole('tab', { name: /Menu Import & Photos/i });
    expect(menuTab).toHaveAttribute('aria-selected', 'true');

    // Return to Billing via nav drawer -> Held Takeaway popover blocks ? and F2 shortcuts
    fireEvent.click(screen.getByRole('button', { name: /Open navigation menu/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Billing$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Takeaway$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Held \(1\)/i }));
    expect(screen.getByRole('dialog', { name: /Held Takeaway Orders/i })).toBeInTheDocument();

    const searchInput = screen.getByLabelText(/search menu items/i);
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.queryByRole('dialog', { name: /Keyboard Shortcuts/i })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'F2' });
    expect(document.activeElement).not.toBe(searchInput);

    // Esc closes Held popover
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Held Takeaway Orders/i })).not.toBeInTheDocument();
  });

  it('hardens Aggregator paste/switch/packaging, renders non-blocking bottom-left status toasts, toggles Held (N), clears empty selected table, and uses Unload confirmation for open tabs', async () => {
    const t1Order = createSettledOrderMock({
      id: 990,
      channel: 'DINE_IN',
      order_mode: 'TABLE_TAB',
      table_number: 'T1',
      status: 'OPEN',
      invoice_number: null,
      daily_token: 5,
      subtotal_paise: 10000,
      cgst_paise: 250,
      sgst_paise: 250,
      total_paise: 10500,
      items: [
        {
          id: 9901,
          order_id: 990,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          base_unit_price_paise: 10000,
          addons_unit_total_paise: 0,
          unit_price_paise: 10000,
          qty: 1,
          kot_printed_qty: 0,
          discount_paise: 0,
          line_total_paise: 10000,
          notes: null,
          addons: [],
        },
      ],
    });
    const heldTakeaway = createSettledOrderMock({
      id: 991,
      channel: 'TAKEAWAY',
      order_mode: 'COUNTER_PAY',
      table_number: null,
      status: 'OPEN',
      invoice_number: null,
      daily_token: 12,
      subtotal_paise: 11000,
      cgst_paise: 275,
      sgst_paise: 275,
      total_paise: 11550,
      items: [
        {
          id: 9911,
          order_id: 991,
          menu_item_id: 20,
          variant_id: null,
          item_name_snapshot: 'Classic Salted Fries',
          base_unit_price_paise: 11000,
          addons_unit_total_paise: 0,
          unit_price_paise: 11000,
          qty: 1,
          kot_printed_qty: 0,
          discount_paise: 0,
          line_total_paise: 11000,
          notes: null,
          addons: [],
        },
      ],
    });

    installMockPosApi({
      getOpenOrders: vi.fn(async () => [t1Order, heldTakeaway]),
      settleOrder: vi.fn(async () => ({
        result: {
          order: createSettledOrderMock({ id: 992, invoice_number: 'AGG/26-27/0001' }),
          items: [],
          payments: [],
        },
        printResults: [{ label: 'Thermal Bill', ok: false, error: 'Spooler offline', rawBase64: 'QQ==' }],
      })),
    });

    render(<App />);
    await loginWithPin('0000');

    // 1. Singular "1 running table" label on Dine-In pill badge
    const cartPanel = screen.getByTestId('cart-panel');
    expect(within(cartPanel).getByLabelText('1 running table')).toBeInTheDocument();

    // 2. Selecting free table T3 with empty cart shows Clear -> 1-click resets to Select Table
    fireEvent.click(screen.getByTestId('active-channel'));
    let tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T3\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • T3/);
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • Select Table/);

    // 3. Loading running T1 -> Clear uses non-danger "Unload T1 from screen?" copy (clean, dirty, and cart.length === 0)
    fireEvent.click(screen.getByTestId('active-channel'));
    tableDialog = await screen.findByRole('dialog', { name: /Dine-In Tables T1 to T12/i });
    fireEvent.click(within(tableDialog).getByRole('button', { name: /^T1\b/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    let unloadDlg = await screen.findByRole('dialog', { name: /Unload T1 from screen\?/i });
    expect(unloadDlg).toHaveTextContent(/held items remain safely open on T1/i);
    let unloadBtn = within(unloadDlg).getByRole('button', { name: /Unload Screen/i });
    expect(unloadBtn.className).toContain('bg-[#C85A28]');
    fireEvent.click(within(unloadDlg).getByRole('button', { name: /Keep Working/i }));

    // Delete unprinted item -> cart.length === 0 on loaded T1 -> Clear STILL shows Unload modal (unsaved edits)
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Decrease quantity of Classic Salted Fries/i }));
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    unloadDlg = await screen.findByRole('dialog', { name: /Unload T1 from screen\?/i });
    expect(unloadDlg).toHaveTextContent(/discard unsaved edits\? Your saved items remain open on T1/i);
    fireEvent.click(within(unloadDlg).getByRole('button', { name: /Unload Screen/i }));
    expect(screen.getByTestId('active-channel')).toHaveTextContent(/Dine-In • Select Table/);

    // 4. Held Takeaway toggle (click twice to open & close) + Clear shows "Unload Token #12 from screen?"
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Takeaway$/i }));
    const heldBtn = within(cartPanel).getByRole('button', { name: /Held \(1\)/i });
    fireEvent.click(heldBtn);
    expect(screen.getByRole('dialog', { name: /Held Takeaway Orders/i })).toBeInTheDocument();
    fireEvent.click(heldBtn);
    expect(screen.queryByRole('dialog', { name: /Held Takeaway Orders/i })).not.toBeInTheDocument();

    fireEvent.click(heldBtn);
    fireEvent.click(screen.getByRole('button', { name: /Token #12/i }));
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Clear$/i }));
    unloadDlg = await screen.findByRole('dialog', { name: /Unload Token #12 from screen\?/i });
    fireEvent.click(within(unloadDlg).getByRole('button', { name: /Unload Screen/i }));

    // 5. Swiggy <-> Zomato: no maxLength, extract digits from prefixed input, packaging normalization + onBlur, inline (4 digits) cue, preserved across Swiggy->Zomato
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Swiggy$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Classic Salted Fries/i }));
    expect(within(cartPanel).getByText('(4 digits)')).toBeInTheDocument();

    const aggCode = screen.getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement;
    expect(aggCode).not.toHaveAttribute('maxLength');
    fireEvent.change(aggCode, { target: { value: ' #0a4b2c9 ' } });
    expect(aggCode.value).toBe('0429');

    const aggPkg = screen.getByLabelText(/Packaging/i) as HTMLInputElement;
    fireEvent.change(aggPkg, { target: { value: '015' } });
    expect(aggPkg.value).toBe('15');
    fireEvent.change(aggPkg, { target: { value: '.' } });
    fireEvent.blur(aggPkg);
    expect(aggPkg.value).toBe('0');
    fireEvent.change(aggPkg, { target: { value: '.5' } });
    fireEvent.blur(aggPkg);
    expect(aggPkg.value).toBe('0.5');
    fireEvent.change(aggPkg, { target: { value: '25.' } });
    fireEvent.blur(aggPkg);
    expect(aggPkg.value).toBe('25');

    // Switch Swiggy -> Zomato keeps code & packaging
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Zomato$/i }));
    expect((screen.getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement).value).toBe('0429');
    expect((screen.getByLabelText(/Packaging/i) as HTMLInputElement).value).toBe('25');

    // CheckoutModal also omits maxLength & normalizes #checkout-packaging onBlur
    fireEvent.click(within(cartPanel).getByRole('button', { name: /Confirm Order/i }));
    const checkoutDlg = await screen.findByRole('dialog', { name: /Checkout/i });
    const chkCode = within(checkoutDlg).getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement;
    expect(chkCode).not.toHaveAttribute('maxLength');
    fireEvent.change(chkCode, { target: { value: ' 48!2@9 ' } });
    expect(chkCode.value).toBe('4829');
    const chkPkg = within(checkoutDlg).getByLabelText(/Packaging/i) as HTMLInputElement;
    fireEvent.change(chkPkg, { target: { value: '0.' } });
    fireEvent.blur(chkPkg);
    expect(chkPkg.value).toBe('0');

    // Settle -> bottom-left toast wrapper, pointer-events-none on [role="status"], pointer-events-auto on [role="alert"]
    fireEvent.click(within(checkoutDlg).getByRole('button', { name: /Confirm & Print/i }));
    const statusToast = await screen.findByRole('status');
    expect(statusToast.className).toContain('pointer-events-none');
    expect(statusToast.parentElement?.className).toContain('bottom-4');
    expect(statusToast.parentElement?.className).toContain('left-4');
    const printAlert = screen.getByRole('alert');
    expect(printAlert.className).toContain('pointer-events-auto');

    // Switching away from Zomato to Takeaway clears pickup code & packaging
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Swiggy$/i }));
    fireEvent.change(screen.getByLabelText(/4-Digit Pickup Code/i), { target: { value: '1234' } });
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Takeaway$/i }));
    fireEvent.click(within(cartPanel).getByRole('button', { name: /^Swiggy$/i }));
    expect((screen.getByLabelText(/4-Digit Pickup Code/i) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Packaging/i) as HTMLInputElement).value).toBe('0');
  });

  it('Bug #15: preserves failed print alerts across screen lock without leaking details on PinLock', async () => {
    let emitOutcome: ((outcome: { label: string; ok: boolean; error?: string; rawBase64?: string }) => void) | undefined;
    const api = installMockPosApi();
    api.onPrintOutcome = vi.fn((cb: (outcome: { label: string; ok: boolean; error?: string; rawBase64?: string }) => void) => {
      emitOutcome = cb;
      return () => undefined;
    });
    render(<App />);
    await loginWithPin('0000');

    // Wait for listener registration, then emit a failed KOT print outcome
    await waitFor(() => expect(emitOutcome).toBeDefined());
    act(() => {
      emitOutcome?.({
        label: 'KOT #9',
        ok: false,
        error: 'Printer offline',
        rawBase64: 'G0BUZXN0',
      });
    });

    expect(await screen.findByText(/KOT #9/i)).toBeInTheDocument();

    // Lock the screen -> sensitive print details hidden, generic count badge shown
    fireEvent.click(screen.getByRole('button', { name: /Lock/i }));
    expect(await screen.findByText(/1 pending print alert/i)).toBeInTheDocument();
    expect(screen.queryByText(/KOT #9/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Printer offline/i)).not.toBeInTheDocument();

    // Unlock again -> alert and Retry Print button are preserved
    await loginWithPin('0000');
    expect(await screen.findByText(/KOT #9/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry Print/i }));
    await waitFor(() => {
      expect(api.retryPrint).toHaveBeenCalledWith('G0BUZXN0', 'KOT #9');
    });
  });
});
