'use client';

import { useState, useTransition } from 'react';
import { createSuperTelegramLinkAction, unlinkSuperTelegramAction } from '@/app/actions/superTelegram';
import Icon from '@/components/icons/Icon';
import { useDict } from '@/lib/i18n/client';
import { Alert, Sq } from './ui';

/** Tizimlar → super adminni botga ulash: demo so'rovlari va admin xabarlari shu Telegram'ga keladi */
export default function SuperTelegramLink({ linked }: { linked: boolean }) {
  const s = useDict().superPanel.systems;
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const connect = () =>
    start(async () => {
      setError(null);
      const r = await createSuperTelegramLinkAction();
      if (r.link) {
        setLink(r.link);
        window.open(r.link, '_blank', 'noopener');
      } else setError(r.error ?? s.tgLinkFailed);
    });

  return (
    <section className="sa-card" id="telegram-link">
      <div className="sa-card-h" style={{ alignItems: 'flex-start' }}>
        <div className="sa-subhead">
          <Sq icon="bell" tone={linked ? 'g' : 'b'} />
          <div>
            <h3>{s.tgLinkTitle}</h3>
            <p>{linked ? s.tgLinkedDesc : s.tgLinkDesc}</p>
          </div>
        </div>
      </div>
      <div className="sa-card-b sa-fields">
        {error && <Alert tone="error">{error}</Alert>}
        {linked && <Alert tone="ok">{s.tgLinked}</Alert>}
        {link && (
          <Alert tone="info">
            {s.tgOpenHint}{' '}
            <a href={link} target="_blank" rel="noopener noreferrer">{s.tgOpenBot}</a>
          </Alert>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="sa-btn sa-btn--tinted" onClick={connect} disabled={pending}>
            <Icon name="send" size={16} />
            {linked ? s.tgRelink : s.tgConnect}
          </button>
          {linked && (
            <form action={unlinkSuperTelegramAction}>
              <button type="submit" className="sa-btn sa-btn--danger">{s.tgUnlink}</button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
