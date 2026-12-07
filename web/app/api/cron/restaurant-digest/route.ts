import { NextRequest } from 'next/server';
import { handleCronRequest } from '@/lib/cronRuns';
import { sendRestaurantDigests } from '@/lib/restaurant/digest';

/** Har kuni 08:00: restoran egalariga kechagi kun hisoboti (Telegram + ilova) — lib/restaurant/digest.ts */
export async function GET(req: NextRequest) {
  return handleCronRequest(req, 'restaurant-digest', async () => ({ ...(await sendRestaurantDigests()) }));
}
