import { NextRequest, NextResponse } from 'next/server';
import { getMasterModels } from '@/lib/masterDb';
import { verifyOAuthState } from '@/lib/instagram/crypto';
import { connectAccount } from '@/lib/instagram/account';
import { rootUrl, tenantAppUrl } from '@/lib/urls';

export const dynamic = 'force-dynamic';

const SECRET = () => process.env.SESSION_SECRET || 'dev-only-session-secret-change-in-prod-32ch';

/**
 * Instagram OAuth qaytishi: ?code&state. `state` — do'kon id + muddat + HMAC (app/actions/instagram.ts → ulash
 * havolasi faqat do'kon egasiga yaratiladi), shuning uchun bu yerda sessiya shart emas (sayt domeni boshqa bo'lishi mumkin).
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const orgId = verifyOAuthState(q.get('state') ?? '', SECRET());
  if (!orgId) return NextResponse.redirect(rootUrl('/'));
  const { Organization } = await getMasterModels();
  const org = await Organization.findById(orgId).select('name slug dbName').lean();
  if (!org) return NextResponse.redirect(rootUrl('/'));
  const back = (status: string) => NextResponse.redirect(tenantAppUrl(org.slug, `/app/ecom/instagram?ig=${status}`));

  const code = q.get('code');
  if (!code) return back(q.get('error') === 'access_denied' ? 'denied' : 'failed');
  const r = await connectAccount({ id: String(org._id), dbName: org.dbName, slug: org.slug, name: org.name }, code, 'admin');
  return back(r.ok ? 'connected' : 'failed');
}
