import Link from 'next/link';
import { searchListings, topCategories, topShops, parseSort, type CatalogSort } from '@/lib/ecom/catalog';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import Icon from '@/components/icons/Icon';
import ListingGrid from '@/components/market/ListingGrid';

type SP = { q?: string; c?: string; s?: string; min?: string; max?: string; sort?: string; page?: string };

function qs(base: SP, patch: Partial<SP>): string {
  const p = new URLSearchParams();
  const v = { ...base, ...patch };
  if (v.q) p.set('q', v.q);
  if (v.c) p.set('c', v.c);
  if (v.s) p.set('s', v.s);
  if (v.min) p.set('min', v.min);
  if (v.max) p.set('max', v.max);
  if (v.sort && v.sort !== 'new') p.set('sort', v.sort);
  if (v.page && v.page !== '1') p.set('page', v.page);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Narx maydoni: faqat musbat butun son, aks holda bo'sh */
function priceParam(v?: string): string {
  const n = Math.floor(Number(String(v ?? '').replace(/\s/g, '')));
  return Number.isFinite(n) && n > 0 ? String(Math.min(n, 1e12)) : '';
}

/** Katalog: chapda filtr paneli (turkum, do'kon, narx, saralash), o'ngda tovarlar (barcha do'konlar) */
export default async function MarketCatalogPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const q = (sp.q ?? '').trim().slice(0, 60);
  const c = (sp.c ?? '').trim().slice(0, 80);
  const s = (sp.s ?? '').trim().slice(0, 80).toLowerCase();
  const min = priceParam(sp.min);
  const max = priceParam(sp.max);
  const sort: CatalogSort = parseSort(sp.sort);
  const page = Math.max(1, Number(sp.page) || 1);
  const d = await getDict();
  const t = d.ecom.market;
  const f = t.filters;
  const [res, cats, shops] = await Promise.all([
    searchListings({ q, category: c || undefined, shop: s || undefined, minPrice: Number(min) || undefined, maxPrice: Number(max) || undefined, sort, page }),
    topCategories(),
    topShops(),
  ]);
  const base: SP = { q, c, s, min, max, sort };
  const filtered = !!(q || c || s || min || max);
  const active = [c, s, min || max].filter(Boolean).length;

  return (
    <>
      <div className="mk-hero">
        <div>
          <h1>{q ? `«${q}»` : d.ecom.brand}</h1>
          <p>{filtered ? tr(t.results, { n: res.total }) : t.tagline}</p>
        </div>
        <label htmlFor="mk-ftog" className="mk-ftog-btn mk-btn mk-btn--ghost">
          <Icon name="filter" size={16} /> {f.title}{active > 0 && <span className="mk-ftog-n">{active}</span>}
        </label>
      </div>
      <input type="checkbox" id="mk-ftog" className="mk-ftog" />
      <div className="mk-cat">
        <aside className="mk-side" aria-label={f.title}>
          <section className="mk-side-sec">
            <h2>{f.sortBy}</h2>
            <nav className="mk-side-list">
              {(['new', 'cheap', 'expensive'] as const).map((x) => (
                <Link key={x} href={`/market${qs(base, { sort: x, page: '1' })}`} aria-current={sort === x ? 'page' : undefined}>{t.sort[x]}</Link>
              ))}
            </nav>
          </section>

          {cats.length > 0 && (
            <section className="mk-side-sec">
              <h2>{f.categories}</h2>
              <nav className="mk-side-list">
                <Link href={`/market${qs(base, { c: '', page: '1' })}`} aria-current={!c ? 'page' : undefined}>{t.all}</Link>
                {cats.map((x) => (
                  <Link key={x.name} href={`/market${qs(base, { c: x.name, page: '1' })}`} aria-current={c === x.name ? 'page' : undefined}>
                    <span>{x.name}</span><small>{x.count}</small>
                  </Link>
                ))}
              </nav>
            </section>
          )}

          <section className="mk-side-sec">
            <h2>{f.price}</h2>
            <form action="/market" className="mk-side-price">
              {q && <input type="hidden" name="q" value={q} />}
              {c && <input type="hidden" name="c" value={c} />}
              {s && <input type="hidden" name="s" value={s} />}
              {sort !== 'new' && <input type="hidden" name="sort" value={sort} />}
              <div className="mk-side-range">
                <input className="mk-input" name="min" inputMode="numeric" placeholder={f.min} defaultValue={min} aria-label={`${f.price} ${f.min}`} />
                <span>—</span>
                <input className="mk-input" name="max" inputMode="numeric" placeholder={f.max} defaultValue={max} aria-label={`${f.price} ${f.max}`} />
              </div>
              <button type="submit" className="mk-btn mk-btn--ghost">{f.apply}</button>
            </form>
          </section>

          {shops.length > 1 && (
            <section className="mk-side-sec">
              <h2>{f.shops}</h2>
              <nav className="mk-side-list">
                <Link href={`/market${qs(base, { s: '', page: '1' })}`} aria-current={!s ? 'page' : undefined}>{t.all}</Link>
                {shops.map((x) => (
                  <Link key={x.slug} href={`/market${qs(base, { s: x.slug, page: '1' })}`} aria-current={s === x.slug ? 'page' : undefined}>
                    <span>{x.name}</span><small>{x.count}</small>
                  </Link>
                ))}
              </nav>
            </section>
          )}

          {filtered && <Link href="/market" className="mk-side-reset">{f.reset}</Link>}
        </aside>

        <div className="mk-cat-main">
          {res.items.length === 0 ? (
            <div className="mk-empty">{filtered ? t.emptySearch : t.empty}</div>
          ) : (
            <ListingGrid items={res.items} d={d} />
          )}
          {res.page < res.pages && (
            <div className="mk-more">
              <Link className="mk-btn mk-btn--ghost" href={`/market${qs(base, { page: String(res.page + 1) })}`}>{t.loadMore}</Link>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
