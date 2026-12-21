'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';

/**
 * Yangi deploydan keyin ochiq qolgan eski sahifa yangi bo'lim JS bo'lagini (chunk) yoki
 * server action'ni topa olmaydi — bu kod xatosi emas, sahifani to'liq yangilash yetadi.
 */
function isStaleDeployError(error: Error): boolean {
  const text = `${error.name} ${error.message}`;
  return /ChunkLoadError|Loading (CSS )?chunk|Failed to fetch dynamically imported module|Failed to find Server Action|Importing a module script failed/i.test(text);
}

const RELOAD_KEY = 'savora_stale_reload_at';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const d = useDict();
  const t = d.shell.error;
  const router = useRouter();
  const stale = isStaleDeployError(error);
  useEffect(() => {
    console.error(error);
    if (!stale) return;
    // Bir marta avtomatik to'liq yangilash (30 s ichida takrorlanmaydi — cheksiz sikl bo'lmasin)
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
      window.location.reload();
    }
  }, [error, stale]);

  // «Qayta urinish»: eskirgan versiyada — to'liq yangilash; aks holda server ma'lumotini qayta olib, qayta chizish
  const retry = () => {
    if (stale) {
      window.location.reload();
      return;
    }
    router.refresh();
    reset();
  };

  const isDb =
    error.message.includes('ECONNREFUSED') ||
    error.message.includes('MongoServerSelectionError') ||
    error.message.includes('MongooseServerSelectionError');

  return (
    <div className="t-error" role="alert">
      <span className="t-error-icon"><Icon name="alert" size={26} /></span>
      <h1>{isDb ? t.dbTitle : t.title}</h1>
      <p>{isDb ? t.dbText : t.text}</p>
      {error.digest && <code>{t.code}{error.digest}</code>}
      <div className="t-error-actions">
        <button type="button" className="t-btn t-btn--filled" onClick={retry}>{d.common.retry}</button>
        <Link href="/app" className="t-btn t-btn--gray">{t.backHome}</Link>
      </div>
    </div>
  );
}
