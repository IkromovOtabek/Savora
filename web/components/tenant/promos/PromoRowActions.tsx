'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import { togglePromoAction, deletePromoAction } from '@/app/actions/promos';
import { toast } from '@/lib/toast';
import { useDict } from '@/lib/i18n/client';

/** Ro'yxat qatori amallari: tahrirlash, yoqish/arxivga, o'chirish (ishlatilgan bo'lsa — arxiv) */
export default function PromoRowActions({ id, active }: { id: string; active: boolean }) {
  const k = useDict().promos;
  const router = useRouter();
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<{ ok: boolean; success?: string; error?: string }>) => {
    if (pending) return;
    start(async () => {
      const r = await fn();
      if (r.ok) { if (r.success) toast(r.success, 'success'); router.refresh(); }
      else if (r.error) toast(r.error, 'error');
    });
  };

  return (
    <div className="pr-actions">
      <Link href={`/app/promos/${id}`} className="btn btn-plain btn-sm">{k.edit}</Link>
      <button type="button" className="btn btn-plain btn-sm" disabled={pending} onClick={() => run(() => togglePromoAction(id, !active))}>
        {active ? k.disable : k.enable}
      </button>
      <button
        type="button"
        className="btn btn-plain btn-sm btn-with-icon"
        disabled={pending}
        aria-label={k.remove}
        title={k.remove}
        onClick={() => { if (confirm(k.removeConfirm)) run(() => deletePromoAction(id)); }}
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  );
}
