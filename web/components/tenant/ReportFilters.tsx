import Link from 'next/link';
import Icon from '@/components/icons/Icon';
import PeriodSeg from './PeriodSeg';
import type { PeriodKey } from '@/lib/period';

/** Hisobot havolasi: bo'sh qiymatli parametrlar tashlanadi */
export function reportHref(path: string, params: Record<string, string | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/**
 * Tahliliy hisobotlar filtri (server): davr (?p=), filial (?b=, faqat egasi va filial > 1), qo'shimcha segmentlar
 * (masalan ABC ko'rsatkichi) va eksport havolasi. `params` — joriy boshqa parametrlar (havolalarda saqlanadi).
 */
export default function ReportFilters({
  path, period, defaultPeriod = 'month', params, branches, branchSel, labels, exportHref, children,
}: {
  path: string;
  period: PeriodKey;
  /** Parametrsiz holatdagi davr (sahifaning parsePeriod sukuti bilan bir xil) */
  defaultPeriod?: PeriodKey;
  params: Record<string, string | undefined>;
  branches: { id: string; name: string }[] | null;
  branchSel: string;
  labels: { period: string; branch: string; all: string; exportCsv: string; exportAria: string };
  exportHref?: string | null;
  children?: React.ReactNode;
}) {
  const withP = { ...params, p: period === defaultPeriod ? undefined : period };
  return (
    <div className="rp-filters">
      <div className="t-filter-row">
        <span className="t-filter-l">{labels.period}</span>
        <PeriodSeg basePath={reportHref(path, { ...params, b: branchSel })} current={period} defaultKey={defaultPeriod} />
      </div>
      {branches && branches.length > 1 && (
        <div className="t-filter-row">
          <span className="t-filter-l">{labels.branch}</span>
          <nav className="t-period-seg" aria-label={labels.branch}>
            <Link href={reportHref(path, { ...withP, b: undefined })} scroll={false} aria-current={!branchSel ? 'page' : undefined}>{labels.all}</Link>
            {branches.map((b) => (
              <Link key={b.id} href={reportHref(path, { ...withP, b: b.id })} scroll={false} aria-current={branchSel === b.id ? 'page' : undefined}>{b.name}</Link>
            ))}
          </nav>
        </div>
      )}
      {children}
      {exportHref && (
        <a href={exportHref} className="btn btn-plain btn-sm btn-with-icon rp-export" aria-label={labels.exportAria}>
          <Icon name="download" size={16} /> {labels.exportCsv}
        </a>
      )}
    </div>
  );
}
