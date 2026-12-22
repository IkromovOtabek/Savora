import { apiJson, readLimited } from '@/lib/ecom/api';
import { parseSort, searchListings } from '@/lib/ecom/catalog';

/** Narx parametri: musbat butun son, aks holda filtrsiz */
function price(v: string | null): number | undefined {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1e12) : undefined;
}

/** GET /api/market/listings?q=&c=&shop=&min=&max=&sort=new|cheap|expensive&page= — ochiq katalog */
export async function GET(req: Request) {
  const limited = await readLimited(req);
  if (limited) return limited;
  const u = new URL(req.url).searchParams;
  const res = await searchListings({
    q: u.get('q') ?? undefined,
    category: u.get('c') || undefined,
    shop: u.get('shop') || undefined,
    minPrice: price(u.get('min')),
    maxPrice: price(u.get('max')),
    sort: parseSort(u.get('sort')),
    page: Number(u.get('page')) || 1,
  });
  return apiJson(res);
}
