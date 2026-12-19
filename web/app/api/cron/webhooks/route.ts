import { NextRequest } from 'next/server';
import { handleCronRequest } from '@/lib/cronRuns';
import { processOutbox } from '@/lib/webhooks/outbox';

/** Har daqiqa: webhook navbatini yuborish (imzo, qayta urinish, jurnal) — lib/webhooks/outbox.ts */
export async function GET(req: NextRequest) {
  return handleCronRequest(req, 'webhooks', async () => ({ ...(await processOutbox()) }));
}
