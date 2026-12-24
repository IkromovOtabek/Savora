import Link from 'next/link';
import { Types } from 'mongoose';
import { getTenantSession } from '@/lib/tenantSession';
import { branchFilter, branchAggMatch, isBranchScoped } from '@/lib/branchScope';
import { fmtDateTime, fmtMoney } from '@/lib/format';
import Icon from '@/components/icons/Icon';
import OnboardingChecklist from '@/components/tenant/OnboardingChecklist';
import PlanLimitsBanner from '@/components/tenant/PlanLimitsBanner';
import { canBackdateSale } from '@/lib/sales/saleDay';
import QuickSaleTrigger from '@/components/tenant/QuickSaleTrigger';
import QuickExpense from '@/components/tenant/QuickExpense';
import { loadExpenseCategories } from '@/lib/financeCategories';
import InstallmentAlert, { OverdueInstallment } from '@/components/tenant/InstallmentAlert';
import { computeInstallmentPlan } from '@/lib/installment';
import { dayBoundaries, toDayPoints, smoothPath } from '@/lib/weekBuckets';
import WeekChart from '@/components/tenant/WeekChart';
import { isDayPeriod, parsePeriod, periodLabel, periodRange } from '@/lib/period';
import PeriodSeg from '@/components/tenant/PeriodSeg';
import DashFilter from '@/components/tenant/DashFilter';
import DashBranchPicker from '@/components/tenant/DashBranchPicker';
import Tilt from '@/components/ui/Tilt';
import type { IconName } from '@/components/icons/Icon';
import { loadUserPermissions } from '@/lib/permissionGuard';
import { parseBusinessType } from '@/lib/businessTypes';
import { getI18n } from '@/lib/i18n/server';
import { tr, fmtDayMonth, fmtMonthYear, qtyWithUnit, WEEKDAYS, WEEKDAYS_SHORT } from '@/lib/i18n/fmt';
import { getStockQty } from '@/lib/productQuantity';
import { getLatestReport } from '@/lib/ai/report';
import { parseAiResult } from '@/lib/ai/validate';
import { openTaskFilter, isTaskOverdue } from '@/lib/tasks';
import { BranchPanel, TopProductsPanel, StaffPanel, LowStockPanel, MyTasksPanel } from '@/components/tenant/DashPanels';
import { ledgerRemaining } from '@/lib/models/tenant/LedgerEntry';
import { loadMoneyState } from '@/lib/moneyState';
import TargetsWidget from '@/components/tenant/TargetsWidget';
import { loadTargetViews } from '@/lib/reports/queries';
import { currentMonthKey } from '@/lib/reports/targets';
import { loadStaffNames, staffName } from '@/lib/staffNames';
import '@/components/tenant/styles/ai.css';
import { SELLER_EXPR } from '@/lib/sales/seller';

export async function generateMetadata() {
  const { d } = await getI18n();
  return { title: d.shell.dash.metaTitle };
}

export default async function TenantDashboard({
  searchParams,
}: {
  searchParams: Promise<{ module?: string; welcome?: string; p?: string; b?: string }>;
}) {
  const sp = await searchParams;
  const { user, org, features, Branch, Product, Sale, User, AiReport, Task, LedgerEntry, FinanceCategory, Order, SalesTarget, CashFlow, BankReceipt } = await getTenantSession();
  const { locale, d } = await getI18n();
  const t = d.shell.dash;

  const perms = await loadUserPermissions(user);
  // AI tavsiya — faqat bugungi keshdan (dashboard ochilganda AI chaqirilmaydi)
  const aiTip = features.ai && perms.has('ai.view')
    ? await getLatestReport({ AiReport }, user, { todayOnly: true }).then((r) => {
        if (!r) return null;
        const res = parseAiResult(r.result);
        const rec = res?.recommendations[0];
        if (rec) return { title: rec.title, detail: rec.detail, source: r.source };
        return res ? { title: t.aiSummary, detail: res.summary, source: r.source } : null;
      }).catch(() => null)
    : null;
  const bizLabel = d.catalog.businessTypes[parseBusinessType(org.businessType ?? 'general')].label;

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // Filial login — barcha statistika faqat o'z filiali bo'yicha
  const scope = branchFilter(user);
  const aggScope = branchAggMatch(user);

  // Bosh sahifa filtri: davr (Hammasi · Kecha · Bugun · Hafta · Oy · Yil · aniq kun) — tushum kartasi, sotuvlar soni,
  // so'nggi sotuvlar, admin panellari, davr ko'rsatkichlari va xodimning «Mening sotuvlarim» kartasi;
  // filial (faqat egasi) — shularga qo'shimcha haftalik grafik ham
  const period = parsePeriod(sp?.p);
  const isToday = period === 'today';
  const { start: pStart, end: pEnd } = periodRange(period, todayStart);
  const inPeriod = { createdAt: { $gte: pStart, $lt: pEnd } };
  const branchSel = user.role === 'admin' && sp?.b && Types.ObjectId.isValid(sp.b) ? sp.b : '';
  const bMatch = branchSel ? { branchId: new Types.ObjectId(branchSel) } : {};
  const periodText = periodLabel(period, t.period, (day) => fmtDayMonth(day, locale));

  // Haftalik grafik — oxirgi 7 kun, kunlik chegaralar server vaqti bo'yicha (todayStart bilan bir xil)
  const weekBounds = dayBoundaries(todayStart, 7);

  const [inStock, salesCount, revenueAgg, debtAgg, recentSales, userCount, branchCount, productCount, weekAgg, guestAgg] = await Promise.all([
    Product.countDocuments({ ...scope, status: 'in_stock' }),
    Sale.countDocuments({ ...scope, ...bMatch, ...inPeriod, status: { $ne: 'cancelled' } }),
    Sale.aggregate([
      { $match: { ...aggScope, ...bMatch, ...inPeriod, status: { $ne: 'cancelled' } } },
      { $group: { _id: null, total: { $sum: '$paidAmount' } } },
    ]),
    // Mijozlar qarzi (bank krediti — bank qarzi, Kredit kassada)
    Sale.aggregate([{ $match: { ...aggScope, status: 'partial', paymentType: { $ne: 'bank_credit' } } }, { $group: { _id: null, total: { $sum: '$remainingAmount' } } }]),
    // Sukut (Bugun) — eng so'nggi sotuvlar sanasidan qat'i nazar; davr tanlansa — shu davr ichidagilar
    Sale.find({ ...scope, ...bMatch, ...(isToday ? {} : inPeriod), status: { $ne: 'cancelled' } }).sort({ createdAt: -1 }).limit(5).lean(),
    User.countDocuments({ active: true }),
    Branch.countDocuments({ active: true }),
    Product.countDocuments({ ...scope }),
    features.sales
      ? Sale.aggregate<{ _id: Date; total: number; count: number }>([
          { $match: { ...aggScope, ...bMatch, createdAt: { $gte: weekBounds[0], $lt: weekBounds[weekBounds.length - 1] }, status: { $ne: 'cancelled' } } },
          { $bucket: { groupBy: '$createdAt', boundaries: weekBounds, default: 'other', output: { total: { $sum: '$paidAmount' }, count: { $sum: 1 } } } },
        ])
      : Promise.resolve([] as { _id: Date; total: number; count: number }[]),
    // Restoran/kafe: kelgan mijozlar — davrda ochilgan (bekor qilinmagan) buyurtmalar, hozir stolda o'tirganlar ham.
    // Mehmon soni kiritilmagan buyurtma (saboy, QR yoki ofitsant kiritmagan) — 1 mijoz
    features.tables
      ? Order.aggregate<{ guests: number; orders: number }>([
          { $match: { ...aggScope, ...bMatch, openedAt: { $gte: pStart, $lt: pEnd }, status: { $ne: 'cancelled' } } },
          { $group: { _id: null, guests: { $sum: { $ifNull: ['$guests', 1] } }, orders: { $sum: 1 } } },
        ]).catch(() => [])
      : Promise.resolve([] as { guests: number; orders: number }[]),
  ]);
  const isAdmin = user.role === 'admin';
  const notCancelled = { status: { $ne: 'cancelled' } };

  // Rolga xos panellar: direktor — filiallar, top mahsulotlar, xodimlar, kam qolgan tovar; xodim — o'z sotuvlari va topshiriqlari
  const [branchAgg, branchList, topAgg, staffAgg, lowStock, myAgg, myTasks, periodAgg] = await Promise.all([
    isAdmin && features.sales
      ? Sale.aggregate<{ _id: unknown; today: number; week: number; count: number }>([
          { $match: { createdAt: { $gte: weekBounds[0] }, ...notCancelled } },
          { $group: {
            _id: '$branchId',
            today: { $sum: { $cond: [{ $gte: ['$createdAt', todayStart] }, '$paidAmount', 0] } },
            week: { $sum: '$paidAmount' },
            count: { $sum: 1 },
          } },
        ])
      : Promise.resolve([]),
    isAdmin ? Branch.find({ active: true }).select('name').lean() : Promise.resolve([]),
    isAdmin && features.sales
      ? Sale.aggregate<{ _id: { name?: string; unit: string }; qty: number; revenue: number }>([
          { $match: { ...inPeriod, ...bMatch, ...notCancelled } },
          // Nom + birlik bo'yicha — "dona" va "kg" miqdori bir songa qo'shilmasin
          { $group: {
            _id: { name: '$productSnapshot.name', unit: { $ifNull: ['$productSnapshot.unit', 'dona'] } },
            qty: { $sum: { $ifNull: ['$productSnapshot.saleQuantity', 1] } },
            revenue: { $sum: '$totalAmount' },
          } },
          { $sort: { revenue: -1 } },
          { $limit: 5 },
        ])
      : Promise.resolve([]),
    isAdmin && features.sales
      ? Sale.aggregate<{ _id: string; count: number; total: number }>([
          { $match: { ...inPeriod, ...bMatch, ...notCancelled } },
          // Sotuvchi: kassada tanlangan (Sale.seller), bo'lmasa kassir (lib/sales/seller)
          { $group: { _id: SELLER_EXPR, count: { $sum: 1 }, total: { $sum: '$totalAmount' } } },
          { $sort: { total: -1 } },
          { $limit: 6 },
        ])
      : Promise.resolve([]),
    features.products
      ? Product.find({
          ...scope, trackQuantity: true, status: 'in_stock',
          $expr: { $lte: [{ $subtract: ['$quantity', '$soldQuantity'] }, 3] },
        }).select('name quantity soldQuantity trackQuantity status unit').limit(5).lean()
      : Promise.resolve([]),
    !isAdmin && features.sales
      ? Sale.aggregate<{ count: number; total: number }>([
          { $match: { ...aggScope, soldBy: user.username, ...inPeriod, ...notCancelled } },
          { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$totalAmount' } } },
        ])
      : Promise.resolve([]),
    !isAdmin && features.tasks
      ? Task.find(openTaskFilter(user)).sort({ dueDate: 1, createdAt: -1 }).limit(5).lean().catch(() => [])
      : Promise.resolve([]),
    isAdmin && features.sales
      ? Sale.aggregate<{ revenue: number; count: number; refunds: number }>([
          { $match: { ...inPeriod, ...bMatch, ...notCancelled } },
          { $group: { _id: null, revenue: { $sum: '$totalAmount' }, count: { $sum: 1 }, refunds: { $sum: { $sum: { $ifNull: ['$returns.refundAmount', []] } } } } },
        ])
      : Promise.resolve([]),
  ]);
  const pStats = periodAgg[0] ?? { revenue: 0, count: 0, refunds: 0 };

  const branchName = new Map(branchList.map((b) => [String(b._id), b.name]));
  const branchRows = branchAgg
    .map((b) => ({ id: String(b._id), name: branchName.get(String(b._id)) ?? d.common.branch, today: b.today, week: b.week, count: b.count }))
    .sort((a, b) => b.week - a.week);
  const topRows = topAgg.map((r) => ({ name: r._id.name || t.unnamed, qty: r.qty, unit: r._id.unit, revenue: r.revenue }));
  const staffRows = staffAgg.map((r) => ({ name: r._id, count: r.count, total: r.total }));
  const lowRows = lowStock.map((p) => {
    const left = getStockQty(p);
    return { id: String(p._id), name: p.name, left, leftText: qtyWithUnit(left, p.unit, d.stock.fields.units) };
  });
  const mine = myAgg[0] ?? { count: 0, total: 0 };
  const taskRows = myTasks.map((x) => ({ id: String(x._id), title: x.title, priority: x.priority, dueDate: x.dueDate, overdue: isTaskOverdue(x) }));

  // Hafta kuni qisqa nomi — joriy tilda (weekBounds[i] = i-kun boshi)
  const week = toDayPoints(weekBounds, weekAgg).map((p, i) => ({ ...p, label: WEEKDAYS_SHORT[locale][weekBounds[i].getDay()] }));
  const weekHasData = week.some((d) => d.total > 0);
  const weekTotal = week.reduce((a, d) => a + d.total, 0);
  const yesterday = week[week.length - 2]?.total ?? 0;
  const revenue = revenueAgg[0]?.total ?? 0;
  // Kechagiga nisbatan o'zgarish — faqat «Bugun» davrida ma'noli
  const revenueDelta = isToday && yesterday > 0 ? Math.round((revenue / yesterday - 1) * 100) : null;
  const scopeName = branchSel ? (branchName.get(branchSel) ?? d.common.branch) : t.allBranches;
  const debtTotal = debtAgg[0]?.total ?? 0;

  // Restoran/kafe — kelgan mijozlar kartasi; bosilsa restoran hisoboti (shu davr va filial bilan) yoki stollar
  const guests = features.tables ? (guestAgg[0] ?? { guests: 0, orders: 0 }) : null;
  const guestsHref = (() => {
    // Hisobotsiz xodim: kassir (to'lov + barcha hisoblar) — kassa oynasi, ofitsant — stollar
    if (!perms.has('reports.view')) return perms.has('sale.create') && perms.has('order.viewAll') ? '/app/tables/cashier' : '/app/tables';
    const q = new URLSearchParams();
    if (period === 'yesterday' || period === 'week' || period === 'month') q.set('p', period);
    else if (isDayPeriod(period)) { q.set('from', period); q.set('to', period); }
    if (branchSel) q.set('b', branchSel);
    const qs = q.toString();
    return `/app/restaurant/reports${qs ? `?${qs}` : ''}`;
  })();

  // Daftar balansi — ochiq yozuvlar qoldig'i (berdim − oldim) va kechikkanlar
  const daftar = features.daftar && perms.has('daftar.manage')
    ? await LedgerEntry.find({ ...scope, status: 'open' }).select('type amount paidAmount dueDate').limit(1000).lean()
        .then((rows) => {
          let given = 0, taken = 0, late = 0;
          for (const e of rows) {
            const left = ledgerRemaining(e);
            if (e.type === 'given') given += left; else taken += left;
            if (new Date(e.dueDate) < todayStart) late++;
          }
          return { given, taken, late };
        })
        .catch(() => null)
    : null;

  // Web xabarnoma — muddati o'tib to'lanmagan nasiya oylari
  const overdueInstallments: OverdueInstallment[] = [];
  if (features.variant || features.nasiya) {
    const now = new Date();
    const insts = await Sale.find({ ...scope, paymentType: 'installment', status: 'partial', remainingAmount: { $gt: 0 } }).limit(200).lean();
    for (const s of insts) {
      const plan = computeInstallmentPlan(s, now);
      if (!plan || plan.overdueCount === 0) continue;
      const overdue = plan.schedule.filter((m) => !m.paid && new Date(m.dueDate).getTime() <= now.getTime());
      overdueInstallments.push({
        saleId: String(s._id),
        product: s.productSnapshot.name,
        customer: s.customerSnapshot?.fullName ?? null,
        months: overdue.length,
        unit: plan.unit,
        // Qisman to'langan oyning faqat qolgan qismi (to'langani kechikkan summaga kirmaydi)
        sum: overdue.reduce((a, m) => a + m.left, 0),
        dueDate: overdue[0].dueDate,
      });
    }
  }

  const now = new Date();
  const dateLabel = `${fmtDayMonth(now, locale)}, ${WEEKDAYS[locale][now.getDay()].toLowerCase()}`;
  // Oylik sotuv targetlari (lib/reports/targets) — hisobot huquqi bilan; egasi filial tanlasa — shu filial targetlari
  const targetViews = features.sales && features.monitoring && perms.has('reports.view')
    ? (await loadTargetViews(SalesTarget, Sale, user, currentMonthKey(), 'widget').catch(() => []))
        .filter((v) => !branchSel || v.branchId === branchSel)
    : [];
  const targetStaff = targetViews.some((v) => v.seller) ? await loadStaffNames(User) : null;
  const targetLabel = (v: (typeof targetViews)[number]) =>
    [v.branchId ? (branchName.get(v.branchId) ?? d.common.branch) : d.analytics.targets.scopeShop,
      v.seller ? (targetStaff ? staffName(targetStaff, v.seller) ?? v.seller : v.seller) : null].filter(Boolean).join(' · ');
  const showSaleCta = features.sales && perms.has('sale.create');
  const canAddProduct = features.products && perms.has('product.create');
  const canKassa = features.kassa && perms.has('kassa.view');
  const canReports = features.monitoring && perms.has('reports.view');
  // Xarajat (sof foydadan ayiriladi) — do'kon egasi, «Kirim-Chiqim» moduli bilan; smenasiz do'konlar ham shu yerdan.
  // Filial xodimi — «Xarajat yozish» huquqi bilan (perms o'chiq modulni kesadi), o'z filiali kassasidan
  const branchExpense = isBranchScoped(user) && perms.has('kassa.expense');
  const canExpense = (isAdmin && features.kirimChiqim) || branchExpense;
  const expenseCategories = canExpense ? await loadExpenseCategories(FinanceCategory) : [];
  const quickCount = [showSaleCta, canAddProduct, canKassa, canExpense, canReports].filter(Boolean).length;

  // «Pul holati» — biznesda hozir qancha pul bor va qayerda (kassa, bank, mijozlar, ombor) va shu oy foydasi.
  // Do'kon egasi va «Hisobotlar» huquqli xodim; filial login — o'z filiali, egasi filial tanlasa — shu filial
  const showMoney = features.sales && (isAdmin || perms.has('reports.view'));
  const moneyBranch = isBranchScoped(user) ? user.branchId : branchSel || undefined;
  const monthStart = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1);
  const money = showMoney
    ? await loadMoneyState({ Sale, Product, Branch, CashFlow, FinanceCategory, BankReceipt }, {
        branchId: moneyBranch, withStock: features.products && perms.has('product.viewCost'),
        monthStart, monthEnd: new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1),
      }).catch(() => null)
    : null;
  // Sof foyda (xarajatlar bilan) — faqat egasiga va «Kirim-Chiqim» moduli bilan (Hisobot sahifasi qoidasi)
  const showNet = isAdmin && features.kirimChiqim;

  // Filial tanlovi sarlavhadagi ro'yxatda (DashBranchPicker) — filtr panelida faqat davr
  const filterActive = period !== 'today';
  const dashHref = (p: string, b: string) => {
    const q = new URLSearchParams();
    if (p !== 'today') q.set('p', p);
    if (b) q.set('b', b);
    const qs = q.toString();
    return `/app${qs ? `?${qs}` : ''}`;
  };
  // Do'kon (filial) tanlash — faqat egasiga; havolalar joriy davrni saqlaydi
  const showBranchPicker = isAdmin && features.sales && branchList.length > 0;
  const branchItems = branchList.map((b) => ({ id: String(b._id), name: b.name }));
  const branchHrefs = Object.fromEntries([['', dashHref(period, '')], ...branchItems.map((b) => [b.id, dashHref(period, b.id)])]);
  const head = (
    <div>
      {showBranchPicker && (
        <DashBranchPicker current={branchSel} allLabel={t.allShops} items={branchItems} hrefFor={branchHrefs} label={t.filterBranch} />
      )}
      <h1 className="t-page-title">{tr(t.greeting, { name: user.username })}</h1>
      <p className="t-page-sub">{dateLabel} · {isAdmin ? (branchSel ? scopeName : t.scopeAll) : t.scopeBranch}</p>
    </div>
  );

  return (
    <div className="t-dash">
      {features.sales ? (
        <DashFilter head={head} active={filterActive} label={t.filterBtn}>
          <div className="t-filter-row">
            <span className="t-filter-l">{t.filterPeriod}</span>
            <PeriodSeg basePath={dashHref('today', branchSel)} current={period} />
          </div>
          {filterActive && <Link href={dashHref('today', branchSel)} scroll={false} className="t-filter-reset">{t.filterReset}</Link>}
        </DashFilter>
      ) : (
        <div className="t-page-head">{head}</div>
      )}

      {sp?.welcome === '1' && (
        <div className="t-note t-note--info">
          {t.welcome}
          {' '}{org.plan?.isTrial ? t.trialStarted : org.plan?.tier === 'free' ? t.freePlan : ''}
          {' '}{tr(t.modulesTuned, { type: bizLabel })}
        </div>
      )}

      {sp?.module === 'disabled' && (
        <div className="t-note t-note--warn">
          {t.moduleDisabled}
        </div>
      )}

      <div className="t-dash-alerts">
        <InstallmentAlert items={overdueInstallments} />
        {user.role === 'admin' && <OnboardingChecklist org={org} features={features} />}
        {user.role === 'admin' && (
          <PlanLimitsBanner org={org} current={{ users: userCount, branches: branchCount, products: productCount }} />
        )}
      </div>

      {/* Asosiy ob'ekt — bugungi tushum (3D), yonida ixcham ko'rsatkichlar */}
      <div className="t-top">
        <Tilt stack className="t-hero" as="section">
          <div className="t-hero-l">
            <span className="t-hero-ic" aria-hidden="true"><Icon name="wallet" size={18} /></span>
            {isToday ? t.todayRevenue : tr(t.periodRevenue, { period: periodText })}
          </div>
          <div className="t-hero-v t-num ux-z">{fmtMoney(revenue)}<small>{d.common.sum}</small></div>
          <div className="t-hero-foot">
            {revenueDelta !== null ? (
              <span className={`t-hero-delta ${revenueDelta >= 0 ? 'is-up' : 'is-down'}`}>
                <span aria-hidden="true">{revenueDelta >= 0 ? '▲' : '▼'}</span> {Math.abs(revenueDelta)}%
                <span className="t-hero-delta-l"> {t.vsYesterday}</span>
              </span>
            ) : isToday ? (
              <span className="t-hero-note">{revenue > 0 ? t.noRevenueYesterday : t.noRevenueToday}</span>
            ) : null}
            {features.sales && <span className="t-hero-note">{t.weekLabel}: <b className="t-num">{fmtMoney(weekTotal)}</b> {d.common.sum}</span>}
          </div>
          {features.sales && weekHasData && <HeroSpark values={week.map((d) => d.total)} />}
        </Tilt>

        <div className={`t-stats ux-strip${(guests ? 1 : 0) + (daftar ? 1 : 0) === 1 ? ' t-stats--4' : ''}`}>
          {isAdmin ? (
            <StatCard
              href={features.sales ? '/app/sales' : undefined}
              icon="cart"
              tone=""
              label={d.common.sales}
              value={String(salesCount)}
              unit={d.common.pcs}
              sub={isToday && !branchSel ? t.todayAllBranches : `${periodText} · ${scopeName}`}
            />
          ) : (
            <StatCard
              href={features.sales ? '/app/sales' : undefined}
              icon="user"
              tone=""
              label={t.mySales}
              value={String(mine.count)}
              unit={d.common.pcs}
              sub={period === 'today' ? tr(t.todaySum, { sum: fmtMoney(mine.total) }) : tr(t.periodSum, { period: periodText, sum: fmtMoney(mine.total) })}
            />
          )}
          {guests && (
            <StatCard
              href={guestsHref}
              icon="users"
              tone="green"
              label={t.guests}
              value={String(guests.guests)}
              unit={t.guestsUnit}
              sub={isToday ? tr(t.guestsToday, { n: guests.orders }) : tr(t.guestsPeriod, { period: periodText, n: guests.orders })}
            />
          )}
          <StatCard
            href={features.sales ? '/app/debts' : undefined}
            icon="clock"
            tone="gold"
            label={t.debtAndInstallment}
            value={fmtMoney(debtTotal)}
            unit={d.common.sum}
            sub={t.totalRemaining}
          />
          <StatCard
            href={features.products ? '/app/products' : undefined}
            icon="box"
            tone="gray"
            label={t.inStock}
            value={String(inStock)}
            unit={d.common.pcs}
            sub={t.readyForSale}
          />
          {daftar && (
            <StatCard
              href="/app/daftar"
              icon="clipboard"
              tone={daftar.late > 0 ? 'red' : 'green'}
              label={d.sales.daftar.dashLabel}
              value={`${daftar.given - daftar.taken > 0 ? '+' : ''}${fmtMoney(daftar.given - daftar.taken)}`}
              unit={d.common.sum}
              sub={daftar.late > 0
                ? tr(d.sales.daftar.dashLate, { n: daftar.late })
                : tr(d.sales.daftar.dashOk, { g: fmtMoney(daftar.given), t: fmtMoney(daftar.taken) })}
            />
          )}
        </div>
      </div>

      {money && (
        <section className="t-card t-money" aria-labelledby="t-money-h">
          <header className="t-money-h">
            <h2 id="t-money-h"><Icon name="wallet" size={18} /> {t.money.title}</h2>
            <small>{moneyBranch ? (branchName.get(moneyBranch) ?? d.common.branch) : t.allBranches}</small>
          </header>
          <div className="t-money-total">
            <span>{t.money.total}</span>
            <b className="t-num">{fmtMoney(money.total)} <small>{d.common.sum}</small></b>
            <small>{money.stock !== null ? t.money.totalHint : t.money.totalHintNoStock}</small>
          </div>
          <ul className="t-money-list">
            <MoneyRow href={canKassa ? '/app/kassa' : undefined} label={t.money.cash} sub={t.money.cashSub} value={money.cash} sum={d.common.sum} />
            {money.bank > 0 && <MoneyRow href={features.creditKassa ? '/app/kredit-kassa' : undefined} label={t.money.bank} sub={t.money.bankSub} value={money.bank} sum={d.common.sum} />}
            <MoneyRow href="/app/debts" label={t.money.debtors} sub={t.money.debtorsSub} value={money.debtors} sum={d.common.sum} />
            {money.stock !== null && <MoneyRow href={features.products ? '/app/products' : undefined} label={t.money.stock} sub={t.money.stockSub} value={money.stock} sum={d.common.sum} />}
          </ul>
          <Link href={canReports ? '/app/monitoring' : '#t-money-h'} className={`t-money-profit${(showNet ? money.net : money.gross) < 0 ? ' is-loss' : ''}`}>
            <span>
              {showNet ? t.money.netProfit : t.money.grossProfit}
              <small>{tr(showNet ? t.money.netSub : t.money.grossSub, { month: fmtMonthYear(monthStart, locale) })}</small>
            </span>
            <b className="t-num">{fmtMoney(showNet ? money.net : money.gross)} <small>{d.common.sum}</small></b>
            {canReports && <Icon name="arrowRight" size={16} />}
          </Link>
        </section>
      )}

      {quickCount > 0 && (
        <nav className="t-qa-row" aria-label={t.quickActions} data-n={quickCount} style={{ '--qa-n': quickCount } as React.CSSProperties}>
          {showSaleCta && <QuickSaleTrigger canBackdate={canBackdateSale(user, org)} />}
          {canAddProduct && (
            <Link href="/app/products/new" className="t-qa">
              <span className="t-qa-ic"><Icon name="box" size={20} /></span>
              <span className="t-qa-t">{t.qaProduct}<small>{t.qaProductSub}</small></span>
            </Link>
          )}
          {canKassa && (
            <Link href="/app/kassa" className="t-qa">
              <span className="t-qa-ic"><Icon name="wallet" size={20} /></span>
              <span className="t-qa-t">{t.qaKassa}<small>{t.qaKassaSub}</small></span>
            </Link>
          )}
          {canExpense && (
            <QuickExpense
              mode={branchExpense ? 'branch' : 'owner'}
              categories={expenseCategories}
              branches={branchList.map((b) => ({ id: String(b._id), name: b.name }))}
            />
          )}
          {canReports && (
            <Link href="/app/monitoring" className="t-qa">
              <span className="t-qa-ic"><Icon name="chart" size={20} /></span>
              <span className="t-qa-t">{t.qaReport}<small>{t.qaReportSub}</small></span>
            </Link>
          )}
        </nav>
      )}

      {aiTip && (
        <Link href="/app/ai" className="t-card ai-dash" aria-label={`${t.aiTip}: ${aiTip.title}`}>
          <span className="ai-dash-ic" aria-hidden="true"><Icon name="sparkles" size={20} /></span>
          <span className="ai-dash-t">
            <small>{t.aiTip}{aiTip.source === 'rules' ? ` · ${t.aiRules}` : ''}</small>
            <b>{aiTip.title}</b>
            <span>{aiTip.detail}</span>
          </span>
          <Icon name="chevron" size={16} className="t-stat-go" />
        </Link>
      )}

      <div className={`t-dash-grid${features.sales ? '' : ' t-dash-grid--one'}`}>
        {features.sales && (
          <section className="t-card t-week" aria-labelledby="t-week-h">
            <div className="t-card-head">
              <h2 id="t-week-h">{t.weekRevenue}</h2>
              {weekHasData && <span className="t-card-meta t-num">{fmtMoney(weekTotal)} {d.common.sum}</span>}
            </div>
            {weekHasData ? (
              <WeekChart points={week} />
            ) : (
              <div className="ux-empty t-week-empty">
                <span className="ux-empty-ic" aria-hidden="true"><Icon name="chart" size={26} /></span>
                <b>{t.weekEmptyTitle}</b>
                <p>{t.weekEmptyText}</p>
                {showSaleCta && <Link href="/app/pos" className="t-btn t-btn--filled">{t.makeSale}</Link>}
              </div>
            )}
          </section>
        )}

        <section aria-labelledby="t-recent-h">
          <div className="t-group-head">
            <h2 id="t-recent-h">{t.recentSales}</h2>
            {features.sales && <Link href={isToday || period === 'all' ? '/app/sales' : `/app/sales?p=${period}`} className="t-link">{t.all}</Link>}
          </div>
          <div className="t-group">
            {recentSales.length === 0 ? (
              <div className="t-empty">
                <p>{t.noSalesYet}</p>
                {showSaleCta && <Link href="/app/pos" className="t-btn t-btn--filled">{t.makeSale}</Link>}
              </div>
            ) : (
              recentSales.map((s) => (
                <Link key={String(s._id)} href={`/app/sales/${s._id}`} className="t-cell">
                  <span className={`t-sq t-sq--${s.paymentType === 'installment' ? 'gold' : s.status === 'paid' ? 'ok' : 'brand'}`} aria-hidden="true">
                    <Icon name={s.paymentType === 'installment' ? 'clock' : 'cart'} size={16} />
                  </span>
                  <span className="t-cell-t">
                    <b>{s.customerSnapshot?.fullName ?? s.productSnapshot?.name ?? s.saleNo}</b>
                    <small>{s.saleNo} · {d.shell.paymentTypes[s.paymentType] ?? s.paymentType} · {fmtDateTime(s.createdAt ?? now)}</small>
                  </span>
                  <span className="t-cell-a">
                    <span className="t-num">{fmtMoney(s.totalAmount)}</span>
                    <span className={`t-pill ${s.status === 'paid' ? 't-pill--ok' : 't-pill--warn'}`}>
                      {d.shell.saleStatuses[s.status] ?? s.status}
                    </span>
                  </span>
                </Link>
              ))
            )}
          </div>
        </section>
      </div>

      {isAdmin && features.sales && (
        <section className="t-period" aria-labelledby="t-period-h">
          <div className="t-period-head">
            <h2 id="t-period-h">{t.period.title}</h2>
            <span className="t-card-meta">{periodText}{branchSel ? ` · ${branchName.get(branchSel) ?? d.common.branch}` : ''}</span>
          </div>
          <div className="ux-strip t-period-strip">
            <div className="ux-stat"><div className="ux-stat-l">{t.period.revenue}</div><div className="ux-stat-v t-num">{fmtMoney(pStats.revenue)}<small>{d.common.sum}</small></div></div>
            <div className="ux-stat"><div className="ux-stat-l">{t.period.count}</div><div className="ux-stat-v t-num">{pStats.count}</div></div>
            <div className="ux-stat"><div className="ux-stat-l">{t.period.avg}</div><div className="ux-stat-v t-num">{fmtMoney(pStats.count ? Math.round(pStats.revenue / pStats.count) : 0)}<small>{d.common.sum}</small></div></div>
            <div className="ux-stat"><div className="ux-stat-l">{t.period.refunds}</div><div className="ux-stat-v t-num">{fmtMoney(pStats.refunds)}<small>{d.common.sum}</small></div></div>
          </div>
        </section>
      )}

      <TargetsWidget views={targetViews} label={targetLabel} t={d.analytics.targets} meta={fmtMonthYear(new Date(), locale)} />

      {isAdmin ? (
        <div className="t-panels">
          {features.sales && branchList.length > 1 && <BranchPanel rows={branchRows} />}
          {features.sales && <TopProductsPanel rows={topRows} meta={periodText} />}
          {features.sales && <StaffPanel rows={staffRows} meta={periodText} />}
          {features.products && <LowStockPanel rows={lowRows} />}
        </div>
      ) : (
        (features.tasks || lowRows.length > 0) && (
          <div className="t-panels">
            {features.tasks && <MyTasksPanel rows={taskRows} />}
            {features.products && lowRows.length > 0 && <LowStockPanel rows={lowRows} />}
          </div>
        )
      )}
    </div>
  );
}

/** Ixcham ko'rsatkich kartasi (tekis, 3D emas — faqat hajmli ikonka). Havola bo'lsa butun karta bosiladi. */
/** «Pul holati» qatori */
function MoneyRow({ href, label, sub, value, sum }: { href?: string; label: string; sub: string; value: number; sum: string }) {
  const body = (
    <>
      <span className="t-money-l">{label}<small>{sub}</small></span>
      <b className="t-num">{fmtMoney(value)} <small>{sum}</small></b>
    </>
  );
  return <li>{href ? <Link href={href}>{body}</Link> : <div>{body}</div>}</li>;
}

function StatCard({
  href, icon, tone, label, value, unit, sub,
}: { href?: string; icon: IconName; tone: '' | 'gold' | 'green' | 'red' | 'gray'; label: string; value: string; unit: string; sub: string }) {
  const body = (
    <>
      <span className={`ux-clay${tone ? ` ux-clay--${tone}` : ''}`} aria-hidden="true"><Icon name={icon} size={20} /></span>
      <span className="t-stat-t">
        <span className="ux-stat-l">{label}</span>
        <span className="ux-stat-v">{value}<small>{unit}</small></span>
        <span className="ux-stat-s">{sub}</span>
      </span>
      {href && <Icon name="chevron" size={16} className="t-stat-go" />}
    </>
  );
  return href
    ? <Link href={href} className="ux-stat t-stat">{body}</Link>
    : <div className="ux-stat t-stat">{body}</div>;
}

/** Hero kartadagi 7 kunlik mini-chiziq (faqat bezak — qiymatlar grafikda va matnda bor). */
function HeroSpark({ values }: { values: number[] }) {
  const W = 220;
  const H = 56;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [4 + (i * (W - 8)) / (values.length - 1), 6 + (H - 12) * (1 - v / max)] as [number, number]);
  const line = smoothPath(pts);
  const [lx, ly] = pts[pts.length - 1];
  return (
    <svg className="t-hero-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="t-spark-a" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".38" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${W - 4},${H} L4,${H} Z`} fill="url(#t-spark-a)" />
      <path d={line} className="t-hero-spark-l" />
      <circle cx={lx} cy={ly} r={4} className="t-hero-spark-d" />
    </svg>
  );
}

