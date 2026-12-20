import { describe, expect, it } from 'vitest';
import { humanizePosError, parsePinRateLimitSeconds, parseStrict4DigitPinPaste } from '../utils/posUi';

describe('humanizePosError (m1)', () => {
  it('maps PIN_RATE_LIMITED, MENU_ITEM_ALREADY_EXISTS, INVALID_AGGREGATOR_ID, and catalog duplicates to friendly copy', () => {
    expect(humanizePosError(new Error('PIN_RATE_LIMITED'), 'Fallback')).toContain('30 seconds');
    expect(
      humanizePosError(
        new Error("Error invoking remote method 'menu:upsertItem': Error: MENU_ITEM_ALREADY_EXISTS: Coffee"),
        'Fallback',
      ),
    ).toBe('A menu item with that name already exists in this category.');
    expect(humanizePosError(new Error('CATEGORY_ALREADY_EXISTS: Drinks'), 'Fallback')).toBe(
      'A category with that name already exists.',
    );
    expect(humanizePosError(new Error('VARIANT_ALREADY_EXISTS: Large'), 'Fallback')).toBe(
      'A variant with that name already exists for this item.',
    );
    expect(humanizePosError(new Error('ADDON_ALREADY_EXISTS: Extra Cheese'), 'Fallback')).toBe(
      'An add-on with that name already exists.',
    );
    expect(humanizePosError(new Error('INVALID_AGGREGATOR_ID'), 'Fallback')).toBe(
      'Enter the 4-digit Swiggy or Zomato order code (0000-9999).',
    );
    expect(humanizePosError(new Error('PIN_ALREADY_IN_USE'), 'Fallback')).toContain(
      'already assigned to another active staff account',
    );
    expect(humanizePosError(new Error('INVALID_PIN_FORMAT'), 'Fallback')).toBe(
      'PIN must be 4 digits (0-9).',
    );
    expect(humanizePosError(new Error('OWNER_PIN_REQUIRED'), 'Fallback')).toBe(
      'Too many wrong PIN attempts. Enter the Owner PIN to unlock and reset.',
    );
    expect(humanizePosError(new Error('PIN_RATE_LIMITED:25'), 'Fallback')).toBe(
      'Too many incorrect Owner PIN attempts. Please wait 25 seconds before trying again.',
    );
    expect(humanizePosError(new Error('STAFF_NOT_FOUND'), 'Fallback')).toBe(
      'Staff account not found.',
    );
    expect(parsePinRateLimitSeconds(new Error('PIN_RATE_LIMITED:12'))).toBe(12);
    expect(parsePinRateLimitSeconds(new Error('PIN_RATE_LIMITED'))).toBeNull();
    expect(parseStrict4DigitPinPaste('1234')).toEqual({ ok: true, value: '1234' });
    expect(parseStrict4DigitPinPaste('12345678').ok).toBe(false);
    expect(parseStrict4DigitPinPaste(' 1234').ok).toBe(false);
    expect(parseStrict4DigitPinPaste('PIN: 12-34').ok).toBe(false);
    expect(parseStrict4DigitPinPaste('abcd').ok).toBe(false);
    expect(parseStrict4DigitPinPaste('١٢٣٤').ok).toBe(false);
    expect(humanizePosError(new Error('POSITIVE_PRICE_REQUIRED'), 'Fallback')).toContain(
      'at least one positive price',
    );
  });

  it('maps all 14 Orders/Outbox error codes (with or without : <id> suffix) and masks unknown underscore codes while preserving normal prose', () => {
    const cases: Array<[string, string]> = [
      ['ORDER_NOT_FOUND', 'Order record could not be found. Refresh orders and try again.'],
      ['OUTBOX_NOT_FOUND', 'WhatsApp receipt record could not be found.'],
      ['KOT_NOT_FOUND', 'Kitchen ticket (KOT) could not be found for this order.'],
      ['CREDIT_NOTE_NOT_FOUND', 'Credit Note could not be found for this order.'],
      ['ORDER_NOT_SETTLED', 'Only settled orders can be voided with a Credit Note.'],
      ['ORDER_NOT_INVOICED', 'This order does not have a finalized invoice to reprint.'],
      ['OUTBOX_ALREADY_SENT', 'This WhatsApp receipt has already been sent.'],
      ['OUTBOX_PROCESSING', 'This WhatsApp receipt is currently being sent. Please wait a moment.'],
      ['OUTBOX_ORDER_VOIDED', 'Cannot retry WhatsApp receipt for a voided order.'],
      ['ORDER_VOIDED', 'This order has been voided and cannot be settled.'],
      ['ORDER_CANCELLED', 'This order was cancelled and cannot be settled.'],
      ['OUTBOX_NOT_APPLICABLE', 'WhatsApp receipt is not applicable for this order.'],
      ['VOID_REASON_REQUIRED', 'Please enter a reason before voiding this invoice.'],
      ['CANCEL_REASON_REQUIRED', 'Please enter a reason before cancelling a KOT item.'],
      ['MENU_ITEM_UNAVAILABLE', 'One or more items in this order are currently sold out or unavailable.'],
      ['TABLE_ALREADY_OCCUPIED', 'That table already has an active running order.'],
    ];

    for (const [code, expected] of cases) {
      expect(humanizePosError(new Error(code), 'Fallback')).toBe(expected);
      expect(humanizePosError(new Error(`${code}: 123`), 'Fallback')).toBe(expected);
      expect(
        humanizePosError(
          new Error(`Error invoking remote method 'orders:action': Error: ${code}: 42`),
          'Fallback',
        ),
      ).toBe(expected);
    }

    expect(humanizePosError(new Error('SOME_FUTURE_ERR: 99'), 'Fallback')).toBe('Fallback');
    expect(humanizePosError(new Error('SOME_FUTURE_ERR'), 'Fallback')).toBe('Fallback');
    expect(humanizePosError(new Error('UPI: pay at counter'), 'Fallback')).toBe(
      'UPI: pay at counter',
    );
  });

  it('maps catalog, inventory, menu import, and settings prefix error codes to friendly messages', () => {
    const cases: Array<[string, string]> = [
      ['MENU_ITEM_NAME_REQUIRED', 'Please enter a menu item name.'],
      ['CATEGORY_NAME_REQUIRED', 'Please enter a category name.'],
      ['VARIANT_NAME_REQUIRED', 'Please enter a variant name.'],
      ['ADDON_NAME_REQUIRED', 'Please enter an add-on name.'],
      ['INVENTORY_NAME_REQUIRED', 'Please enter a stock item name.'],
      ['INVALID_PAISE_PRICE', 'Price must be zero or a positive amount.'],
      [
        'INVALID_MENU_PAYLOAD',
        'Menu import payload is invalid. Verify categories and items and try again.',
      ],
      ['INVALID_MOVEMENT_QTY', 'Enter a valid positive quantity for this stock movement.'],
      ['INVALID_UNIT_COST', 'Unit cost must be zero or a positive amount.'],
      ['INVALID_LOW_STOCK_THRESHOLD', 'Low stock threshold must be zero or a positive number.'],
      [
        'INVENTORY_ITEM_NOT_FOUND',
        'Stock item could not be found. Refresh inventory and try again.',
      ],
      ['VARIANT_NOT_FOUND', 'Menu item variant could not be found. Refresh menu and try again.'],
      ['ADDON_NOT_FOUND', 'Add-on could not be found. Refresh menu and try again.'],
      ['MENU_ITEM_NOT_FOUND', 'Menu item could not be found. Refresh menu and try again.'],
      ['INVALID_INVOICE_PREFIX', 'Invoice prefix must be 1 to 10 alphanumeric characters.'],
      ['INVALID_CREDIT_NOTE_PREFIX', 'Credit Note prefix must be 1 to 10 alphanumeric characters.'],
      ['INVALID_AGGREGATOR_PREFIX', 'Aggregator prefix must be 1 to 10 alphanumeric characters.'],
    ];

    for (const [code, expected] of cases) {
      expect(humanizePosError(new Error(code), 'Fallback')).toBe(expected);
      expect(
        humanizePosError(
          new Error(`Error invoking remote method 'catalog:action': Error: ${code}: detail`),
          'Fallback',
        ),
      ).toBe(expected);
    }
  });
});
