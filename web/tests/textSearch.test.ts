import { describe, expect, it } from 'vitest';
import { matchesWords, searchWords, wordsFilter } from '@/lib/textSearch';

describe('textSearch', () => {
  it("so'zlarga bo'ladi", () => {
    expect(searchWords('  IPHONE 18  Pro-Max ')).toEqual(['iphone', '18', 'pro', 'max']);
    expect(searchWords('')).toEqual([]);
  });
  it("har so'z so'z boshi sifatida, tartib ixtiyoriy", () => {
    const w = searchWords('iphone 18 pro max');
    expect(matchesWords(['Apple iPhone 18 Pro Max 256GB'], w)).toBe(true);
    expect(matchesWords(['iPhone 18 Max Pro'], searchWords('iphone 18 max pro'))).toBe(true);
    expect(matchesWords(['iPhone 18 Pro Maximum'], w)).toBe(true);
    expect(matchesWords(['iPhone 18 Pro'], w)).toBe(false);
    expect(matchesWords(['iPhone 180 Pro Max'], w)).toBe(false);
    expect(matchesWords(['Product iPhone 18 Maximum'], searchWords('pro'))).toBe(true);
    expect(matchesWords(['Samsung A55'], searchWords('i'))).toBe(false);
  });
  it('apostroflar bir xil', () => {
    expect(matchesWords(["G‘ilof qora"], searchWords("g'ilof"))).toBe(true);
  });
  it('regex belgilari ekranlanadi', () => {
    expect(() => matchesWords(['a(b'], searchWords('a(b'))).not.toThrow();
    expect(wordsFilter(['name'], [])).toBeNull();
  });
});
