import { apiRoute } from '@/lib/api/auth';
import { listStock } from '@/lib/api/v1';

/** GET /api/v1/stock — filiallar bo'yicha qoldiq */
export const GET = apiRoute('stock:read', (ctx, req) => listStock(ctx, new URL(req.url)));
