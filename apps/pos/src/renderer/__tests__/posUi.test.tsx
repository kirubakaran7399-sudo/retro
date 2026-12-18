import { describe, expect, it } from 'vitest';
import { humanizePosError } from '../utils/posUi';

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
});
