/** Yorliq → TSPL: o'lcham, Code 128, narx, kirill transliteratsiyasi, faqat ASCII, nusxalar = PRINT soni */
import { describe, expect, it } from 'vitest';
import { labelTspl, tsplText } from '@/lib/labels/tspl';
import { defaultLabelSettings, type LabelField, type LabelItem } from '@/lib/labels/settings';

const ctx = { shopName: "Do'kon", texts: { sum: "so'm", warranty: 'Kafolat: {n} oy' } };
const item: LabelItem = { id: '1', name: 'Гречка «Мистраль» 900 г', code: '4780000000007', codeKind: 'barcode', price: 12000, available: 1, warrantyMonths: 6 };

describe('labelTspl', () => {
  it('40×30: SIZE/GAP, barkod markazda, narx, bitta PRINT', () => {
    const s = { ...defaultLabelSettings(false), fields: ['shop', 'name', 'code', 'price', 'warranty'] as LabelField[] };
    const txt = new TextDecoder().decode(labelTspl([item], s, ctx));
    const lines = txt.split('\r\n');
    expect(lines[0]).toBe('SIZE 40 mm,30 mm');
    expect(lines[1]).toBe('GAP 2 mm,0 mm');
    expect(txt).toContain('"Grechka \'Mistral\' 900 g"');
    expect(txt).toMatch(/BARCODE \d+,\d+,"128",\d+,0,0,[123],[123],"4780000000007"/);
    expect(txt).toContain('"12 000 so\'m"');
    expect(txt).toContain('Kafolat: 6 oy');
    expect(txt.match(/PRINT 1,1/g)).toHaveLength(1);
    expect(txt.endsWith('\r\n')).toBe(true);
    // Faqat ASCII
    expect([...labelTspl([item], s, ctx)].every((b) => b < 0x80)).toBe(true);
    // Barkod yorliqdan chiqmaydi: x ≥ 0 va x + modullar × narrow ≤ 320 nuqta (40 mm)
    const m = /BARCODE (\d+),\d+,"128",\d+,0,0,(\d)/.exec(txt)!;
    expect(Number(m[1])).toBeGreaterThanOrEqual(0);
    expect(Number(m[1]) * 2).toBeLessThanOrEqual(320);
  });
  it('har yorliq (nusxa) — alohida PRINT', () => {
    const txt = new TextDecoder().decode(labelTspl([item, item, item], { ...defaultLabelSettings(false), width: 58, height: 40 }, ctx));
    expect(txt.match(/^CLS$/gm)).toHaveLength(3);
    expect(txt.match(/PRINT 1,1/g)).toHaveLength(3);
    expect(txt.startsWith('SIZE 58 mm,40 mm')).toBe(true);
  });
  it("matn: o'zbek tutuq, kirill (o'zbekcha harflar), qo'shtirnoq xavfsiz", () => {
    expect(tsplText('Oʻzbekiston')).toBe("O'zbekiston");
    expect(tsplText('Қўқон ғалла Ҳа')).toBe("Qo'qon g'alla Ha");
    expect(tsplText('Ёлка "А"')).toBe("Yolka 'A'");
    expect(tsplText('中')).toBe('?');
  });
});
