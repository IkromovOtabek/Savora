import { apiRoute } from '@/lib/api/auth';
import { listBranches } from '@/lib/api/v1';

/** GET /api/v1/branches — filiallar (qoldiq va mahsulotlardagi branchId uchun) */
export const GET = apiRoute(['products:read', 'stock:read', 'sales:read'], (ctx) => listBranches(ctx));
