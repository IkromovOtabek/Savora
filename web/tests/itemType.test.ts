import { describe, expect, it } from 'vitest';
import { itemTypeFilter, itemTypeOf, parseItemType } from '@/lib/productKinds';

describe('Telefon / aksessuar turi', () => {
  it('formadagi qiymat: noma\'lum — telefon', () => {
    expect(parseItemType('accessory')).toBe('accessory');
    expect(parseItemType('phone')).toBe('phone');
    expect(parseItemType(null)).toBe('phone');
    expect(parseItemType('x')).toBe('phone');
  });
  it('eski yozuv (maydonsiz) — telefon', () => {
    expect(itemTypeOf({})).toBe('phone');
    expect(itemTypeOf({ itemType: null })).toBe('phone');
    expect(itemTypeOf({ itemType: 'accessory' })).toBe('accessory');
  });
  it('filtr: telefon — maydoni yo\'qlar ham', () => {
    expect(itemTypeFilter('phone')).toEqual({ itemType: { $ne: 'accessory' } });
    expect(itemTypeFilter('accessory')).toEqual({ itemType: 'accessory' });
  });
});
