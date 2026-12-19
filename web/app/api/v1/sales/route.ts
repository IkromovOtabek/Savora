import { apiRoute } from '@/lib/api/auth';
import { listSales } from '@/lib/api/v1';

/** GET /api/v1/sales — sotuvlar davr bo'yicha (from, to, branchId, status), to'lovlar va qaytarishlar bilan */
export const GET = apiRoute('sales:read', (ctx, req) => listSales(ctx, new URL(req.url)));
