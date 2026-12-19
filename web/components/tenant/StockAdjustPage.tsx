import { getTenantSession } from '@/lib/tenantSession';
import { branchFilter, isBranchScoped } from '@/lib/branchScope';
import { userCan } from '@/lib/permissionGuard';
import { getStockQty } from '@/lib/productQuantity';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import StockAdjustForm, { type AdjustProduct } from './StockAdjustForm';
import CancelAdjustButton from './CancelAdjustButton';
import { getDict } from '@/lib/i18n/server';
import { tr } from '@/lib/i18n/fmt';
import './styles/stockAdjust.css';

const PRODUCT_LIMIT = 3000;

/** Qayta baholash / hisobdan chiqarish sahifasi: chapda hujjat, pastda hujjatlar tarixi */
export default async function StockAdjustPage({ mode, initialIds }: { mode: 'revaluation' | 'writeoff'; initialIds?: string }) {
  const { user, Product, StockAdjustment } = await getTenantSession();
  const d = await getDict();
  const k = d.stock.adjust;
  const canViewCost = await userCan(user, 'product.viewCost');
  // Bekor qilish huquqi — yaratish bilan bir xil
  const canCancel = await userCan(user, mode === 'writeoff' ? 'stock.writeOff' : 'stock.adjust');

  const [products, docs] = await Promise.all([
    // Xizmat/to'plamning o'z qoldig'i yo'q — hisobdan chiqarish va qayta baholashda ko'rinmaydi
    Product.find({ ...branchFilter(user), status: 'in_stock', kind: { $nin: ['service', 'bundle'] } })
      .select('name imei barcode productId salePrice wholesalePrice purchasePrice trackQuantity quantity soldQuantity status unit')
      .sort({ name: 1 })
      .limit(PRODUCT_LIMIT)
      .lean(),
    StockAdjustment.find({ type: mode, ...(isBranchScoped(user) ? { branchId: user.branchId } : {}) })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
  ]);

  const list: AdjustProduct[] = products.map((p) => ({
    id: String(p._id),
    name: p.name,
    code: p.barcode || p.productId || p.imei,
    salePrice: p.salePrice ?? 0,
    wholesalePrice: p.wholesalePrice && p.wholesalePrice > 0 ? p.wholesalePrice : undefined,
    tracked: p.trackQuantity ?? false,
    available: getStockQty(p),
    unit: p.unit ?? null,
    ...(canViewCost ? { purchasePrice: p.purchasePrice ?? 0 } : {}),
  }));

  // Faqat shu ro'yxatda bor (qoldiqdagi, o'z filiali) mahsulotlar — qolganlari jim tashlanadi
  const known = new Set(list.map((p) => p.id));
  const preselected = [...new Set((initialIds ?? '').split(','))].filter((id) => /^[a-f0-9]{24}$/i.test(id) && known.has(id)).slice(0, 200);

  return (
    <>
      <div className="t-page-head">
        <div>
          <h1 className="t-page-title">{mode === 'revaluation' ? k.revalTitle : k.woTitle}</h1>
          <p className="t-page-sub">{mode === 'revaluation' ? k.revalSub : k.woSub}</p>
        </div>
      </div>

      <StockAdjustForm mode={mode} products={list} initialIds={preselected} />

      <h2 className="sa-h">{k.history}</h2>
      {docs.length === 0 ? (
        <div className="sa-empty sa-empty--sm"><span>{k.historyEmpty}</span></div>
      ) : (
        <ul className="sa-docs">
          {docs.map((doc) => (
            <li key={String(doc._id)} className={doc.cancelledAt ? 'sa-doc--cancelled' : undefined}>
              <details>
                <summary>
                  <span className="sa-doc-no">{doc.docNo}</span>
                  <span className="sa-doc-meta">
                    <b>{tr(k.items, { n: doc.items.length })}{doc.reason ? ` · ${k.reasons[doc.reason]}` : ''}{doc.cancelledAt ? ` · ${k.cancelled}` : ''}</b>
                    <small>{doc.createdAt ? fmtDateTime(doc.createdAt) : ''} · {doc.by}{doc.note ? ` · ${doc.note}` : ''}</small>
                  </span>
                  {mode === 'writeoff' && canViewCost && <b className="sa-doc-cost">− {fmtMoney(doc.totalCost)} {d.common.sum}</b>}
                </summary>
                <ul className="sa-doc-items">
                  {doc.items.map((it, i) => (
                    <li key={i}>
                      <span>{it.name}</span>
                      {mode === 'revaluation'
                        ? <span className="sa-doc-price">{fmtMoney(it.oldSalePrice ?? 0)} → <b>{fmtMoney(it.newSalePrice ?? 0)}</b></span>
                        : <span className="sa-doc-price">× {it.qty}{canViewCost ? ` · ${fmtMoney((it.qty ?? 0) * (it.purchasePrice ?? 0))}` : ''}</span>}
                    </li>
                  ))}
                </ul>
                {canCancel && !doc.cancelledAt && doc.reason !== 'production_scrap' && doc.reason !== 'inventory' && (
                  <CancelAdjustButton docId={String(doc._id)} docNo={doc.docNo} />
                )}
                {doc.cancelledAt && (
                  <p className="sa-doc-cancelled">{k.cancelled}: {fmtDateTime(doc.cancelledAt)} · {doc.cancelledBy}</p>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
