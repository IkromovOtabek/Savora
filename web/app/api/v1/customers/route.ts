import { apiRoute } from '@/lib/api/auth';
import { createCustomer, listCustomers } from '@/lib/api/v1';

/** GET /api/v1/customers — mijozlar; POST — yangi mijoz (telefon bo'yicha takror yaratilmaydi) */
export const GET = apiRoute('customers:read', (ctx, req) => listCustomers(ctx, new URL(req.url)));
export const POST = apiRoute('customers:write', (ctx, req) => createCustomer(ctx, req));
