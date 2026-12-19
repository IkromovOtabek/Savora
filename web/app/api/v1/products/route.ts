import { apiRoute } from '@/lib/api/auth';
import { listProducts } from '@/lib/api/v1';

/** GET /api/v1/products — mahsulotlar (kursor, updatedSince, branchId, barcode, itemCode, includeDeleted) */
export const GET = apiRoute('products:read', (ctx, req) => listProducts(ctx, new URL(req.url)));
