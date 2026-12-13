import type { Addon, Channel, MenuItemVariant } from '@retro/shared';
import type { MenuItemWithDetails } from '../shared/posApi';

export const QUICK_KITCHEN_NOTES = [
  'Less Spicy',
  'No Onion',
  'No Mayo',
  'Extra Crispy',
  'Make Parcel',
] as const;

export const TABLE_NUMBERS = [
  'T1',
  'T2',
  'T3',
  'T4',
  'T5',
  'T6',
  'T7',
  'T8',
  'T9',
  'T10',
  'T11',
  'T12',
] as const;

export interface CartAddonSelection {
  addonId: number;
  name: string;
  pricePaise: number;
  qtyPerItem: number;
}

export interface CartLine {
  localId: string;
  orderItemId?: number;
  kotPrintedQty: number;
  menuItemId: number;
  variantId: number | null;
  itemName: string;
  qty: number;
  baseUnitPricePaise: number;
  addons: CartAddonSelection[];
  notes: string | null;
}

export function getChannelPricePaise(
  source: Pick<
    MenuItemWithDetails | MenuItemVariant,
    'dine_in_price_paise' | 'takeaway_price_paise' | 'swiggy_price_paise' | 'zomato_price_paise'
  >,
  channel: Channel,
): number {
  const raw =
    channel === 'DINE_IN'
      ? source.dine_in_price_paise
      : channel === 'TAKEAWAY'
        ? source.takeaway_price_paise
        : channel === 'SWIGGY'
          ? source.swiggy_price_paise
          : source.zomato_price_paise;

  return raw > 0 ? raw : source.dine_in_price_paise;
}

export function buildCartLineSignature(
  menuItemId: number,
  variantId: number | null,
  notes: string | null,
  addons: CartAddonSelection[],
): string {
  const addonSig = addons
    .map((a) => `${a.addonId}:${a.qtyPerItem}`)
    .sort()
    .join(',');
  return `${menuItemId}|${variantId ?? ''}|${(notes ?? '').trim()}|${addonSig}`;
}

export function computeLineUnitTotalPaise(line: Pick<CartLine, 'baseUnitPricePaise' | 'addons'>): number {
  const addonsSum = line.addons.reduce((acc, a) => acc + a.pricePaise * a.qtyPerItem, 0);
  return line.baseUnitPricePaise + addonsSum;
}

export function getItemAvailableAddons(
  item: MenuItemWithDetails,
  allAddons: Addon[],
): Addon[] {
  const linked = new Set(item.addonIds);
  return allAddons.filter((a) => a.is_active && (linked.has(a.id) || a.is_global));
}
