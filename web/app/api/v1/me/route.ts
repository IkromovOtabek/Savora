import { apiRoute } from '@/lib/api/auth';
import { API_SCOPES } from '@/lib/api/scopes';
import { whoAmI } from '@/lib/api/v1';

/** GET /api/v1/me — kalit qaysi do'konga tegishli va qanday ruxsatlari bor (ulanishni tekshirish) */
export const GET = apiRoute([...API_SCOPES], (ctx) => whoAmI(ctx));
