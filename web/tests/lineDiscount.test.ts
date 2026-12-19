import { describe, expect, it } from 'vitest';
import { percentOff, priceAfterPercent, saleListPrice } from '@/lib/posCart';

describe('qator chegirmasi', () => {
  it('foiz: asl narxdan qancha arzon', () => {
    expect(percentOff(1_000_000, 850_000)).toBe(15);
    expect(percentOff(3_000_000, 2_750_000)).toBe(8.3);
    expect(percentOff(1_000_000, 1_000_000)).toBe(0);
    expect(percentOff(1_000_000, 1_200_000)).toBe(0);
    expect(percentOff(0, 500)).toBe(0);
  });
  it('foizdan narx', () => {
    expect(priceAfterPercent(1_000_000, 15)).toBe(850_000);
    expect(priceAfterPercent(999, 33)).toBe(669);
    expect(priceAfterPercent(1000, 150)).toBe(0);
  });
  it('asl narx: listTotal yoki summa + kassa chegirmasi', () => {
    expect(saleListPrice({ totalAmount: 850, listTotal: 1000 })).toBe(1000);
    expect(saleListPrice({ totalAmount: 850, discount: 150 })).toBe(1000);
    expect(saleListPrice({ totalAmount: 900 })).toBe(900);
    // Eski noto'g'ri listTotal summadan kichik bo'lsa — summa
    expect(saleListPrice({ totalAmount: 900, listTotal: 800 })).toBe(900);
  });
});
