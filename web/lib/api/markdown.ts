/**
 * Juda kichik Markdown tahlilchisi — faqat o'zimiz yozgan API hujjati uchun (public/developers/savora-api-v1.md):
 * # sarlavhalar, paragraf, «- » ro'yxat, «1. » raqamli ro'yxat, ``` kod bloki, | jadval |, `kod`, **qalin**.
 * HTML chiqarmaydi — bloklar ro'yxati (React komponent chizadi, matn avtomatik ekranlanadi).
 */
export type MdInline = { t: 'text' | 'code' | 'bold'; v: string };
export type MdBlock =
  | { kind: 'h'; level: 1 | 2 | 3; text: string; id: string }
  | { kind: 'p'; inl: MdInline[] }
  | { kind: 'ul' | 'ol'; items: MdInline[][] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; head: MdInline[][]; rows: MdInline[][][] };

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[`*']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) });
    out.push(m[1] !== undefined ? { t: 'code', v: m[1] } : { t: 'bold', v: m[2] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
  return out;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => parseInline(c.trim()));

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      out.push({ kind: 'code', text: buf.join('\n') });
      continue;
    }
    const h = /^(#{1,3}) (.+)$/.exec(line);
    if (h) {
      out.push({ kind: 'h', level: h[1].length as 1 | 2 | 3, text: h[2], id: slugify(h[2]) });
      i++;
      continue;
    }
    if (line.startsWith('|')) {
      const head = cells(line);
      i += 2; // sarlavha + |---|
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(cells(lines[i++]));
      out.push({ kind: 'table', head, rows });
      continue;
    }
    const li = /^(- |\d+\. )/.exec(line);
    if (li) {
      const ordered = li[1] !== '- ';
      const items: MdInline[][] = [];
      while (i < lines.length && /^(- |\d+\. )/.test(lines[i])) items.push(parseInline(lines[i++].replace(/^(- |\d+\. )/, '')));
      out.push({ kind: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (line.trim() === '') { i++; continue; }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,3} |```|\||- |\d+\. )/.test(lines[i])) buf.push(lines[i++]);
    out.push({ kind: 'p', inl: parseInline(buf.join(' ')) });
  }
  return out;
}
