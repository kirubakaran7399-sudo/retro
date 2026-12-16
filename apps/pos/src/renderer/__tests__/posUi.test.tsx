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
});
