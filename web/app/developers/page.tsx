import fs from 'fs';
import path from 'path';
import PublicPage from '@/components/auth/PublicPage';
import MarkdownDoc from '@/components/developers/MarkdownDoc';
import { parseMarkdown } from '@/lib/api/markdown';
import { getI18n } from '@/lib/i18n/server';
import '@/components/developers/developers.css';

/** Hujjat manbasi — public/developers/savora-api-v1.md (docs/API_V1.md shu faylga havola); xom fayl ham ochiq */
const DOC_PATH = path.join(process.cwd(), 'public', 'developers', 'savora-api-v1.md');

function loadDoc(): string {
  try {
    return fs.readFileSync(DOC_PATH, 'utf8');
  } catch {
    return '# Savora REST API v1\n\nHujjat vaqtincha mavjud emas.';
  }
}

export async function generateMetadata() {
  const { d } = await getI18n();
  return { title: d.developers.docsMetaTitle, description: d.developers.docsMetaDesc };
}

/** Ochiq API hujjati (o'zbekcha) — integratorlar uchun */
export default async function DevelopersPage() {
  const { locale, d } = await getI18n();
  const blocks = parseMarkdown(loadDoc());
  const first = blocks[0]?.kind === 'h' && blocks[0].level === 1 ? blocks[0].text : 'Savora REST API v1';
  const toc = blocks.filter((b) => b.kind === 'h' && b.level === 2) as { text: string; id: string }[];
  return (
    <PublicPage title={first} lead={d.developers.docsLead} wide>
      {locale === 'ru' && <p className="pp-note" lang="ru">{d.developers.docsLangNote}</p>}
      <p><a href="/developers/savora-api-v1.md" download>{d.developers.docsDownload}</a></p>
      <nav className="pp-toc" aria-label={d.landing.public.toc}>
        <b>{d.landing.public.toc}</b>
        <ol>{toc.map((h) => <li key={h.id}><a href={`#${h.id}`}>{h.text}</a></li>)}</ol>
      </nav>
      <MarkdownDoc blocks={blocks.slice(1)} />
    </PublicPage>
  );
}
