import { NextRequest } from 'next/server';
import { handleCronRequest } from '@/lib/cronRuns';
import { sendRestaurantAlerts } from '@/lib/restaurant/alerts';

/** Har 15 daqiqada: restoranlarga og'ish signallari (ilova + Telegram) — lib/restaurant/alerts.ts */
export async function GET(req: NextRequest) {
  return handleCronRequest(req, 'restaurant-alerts', async () => ({ ...(await sendRestaurantAlerts()) }));
}
