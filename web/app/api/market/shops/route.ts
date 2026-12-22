import { apiJson, readLimited } from '@/lib/ecom/api';
import { topShops } from '@/lib/ecom/catalog';

/** GET /api/market/shops — eng ko'p tovarli do'konlar (katalog filtri) */
export async function GET(req: Request) {
  const limited = await readLimited(req);
  if (limited) return limited;
  return apiJson({ items: await topShops() });
}
