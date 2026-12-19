import Script from 'next/script';
import CardApp from './CardApp';
import { getDict } from '@/lib/i18n/server';

export async function generateMetadata() {
  const d = await getDict();
  return { title: d.loyaltyCard.metaTitle };
}

/** Do'kon mijozining sodiqlik kartasi — Telegram Mini App (savora.uz/tg/card). Bot «Kartani ochish» tugmasidan ochiladi. */
export default function TgCardPage() {
  return (
    <>
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="beforeInteractive" />
      <CardApp />
    </>
  );
}
