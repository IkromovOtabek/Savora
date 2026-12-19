import { apiRoute } from '@/lib/api/auth';
import { createOrder } from '@/lib/api/v1';

/** POST /api/v1/orders — onlayn buyurtma (do'konning «Onlayn buyurtmalar» ro'yxatiga «yangi» bo'lib tushadi) */
export const POST = apiRoute('orders:write', (ctx, req) => createOrder(ctx, req));
