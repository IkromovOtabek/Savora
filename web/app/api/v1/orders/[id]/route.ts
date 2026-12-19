import { apiRoute } from '@/lib/api/auth';
import { getOrder } from '@/lib/api/v1';

/** GET /api/v1/orders/:id — buyurtma holati (new → accepted → completed | rejected | cancelled) */
export const GET = apiRoute('orders:write', (ctx, _req, params) => getOrder(ctx, params.id ?? ''));
