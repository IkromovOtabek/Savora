// Nasiya to'lov tartibi matnlari: kunlik / haftalik / oylik (lib/installment InstallmentUnit).
// Ishlatish: d.sales.periods[plan.unit]. {n} — to'lov (davr) tartib raqami yoki soni.

const uzPeriod = (w: string, adj: string) => ({
  /** To'lov tartibi tanlovi */
  name: adj,
  count: `{n} ${w}`,
  late: [`{n} ${w} kechikkan`, `{n} ${w} kechikkan`, `{n} ${w} kechikkan`] as readonly [string, string, string],
  /** «3-oy» */
  nth: `{n}-${w}`,
  payment: `${adj} to'lov`,
  short: adj,
  listAria: `${adj} to'lovlar`,
  cellAria: `{n}-${w}, {sum} so'm, {state} — to'lash`,
  payTitle: `{n}-${w} to'lovi`,
  payPartial: `{n}-${w} (qisman)`,
  payRange: `{from}–{to}-${w} to'lovi`,
  payRangePartial: `{from}–{to}-${w} ({to}-${w} qisman)`,
  carryLine: `{sum} so'm {from}–{to}-${w}larga bo'lindi`,
  carryOne: `{sum} so'm {from}-${w}ga o'tkazildi`,
  paidThis: `Shu ${w}ga to'langan`,
  leftThis: `Shu ${w}dan qoldi`,
  leftUpTo: `{n}-${w}gacha qoldi`,
  leftAfterPay: `Bu ${w}dan qoladi`,
  leftOf: `{n}-${w}dan qoladi`,
  fifoHint: `To'lov avval {n}-${w}ga yoziladi, ortig'i keyingi ${w}larga o'tadi.`,
  staysHint: `Qoldiq shu ${w}da qoladi — ${w} to'liq yopilgach keyingi ${w}ga o'tiladi.`,
  shiftedOut: `{sum} keyingi ${w}larga o'tdi`,
  paidOf: `{paid} / {total} ${w} to'langan`,
  ratio: `{paid}/{total} ${w}`,
  paidCount: `To'langan ${w}lar`,
  lineSum: `{n} ${w} × {sum}`,
  term: `Muddat (${w})`,
  countField: `${w[0].toUpperCase()}${w.slice(1)}lar soni`,
  lastN: `Oxirgi ({n}-) ${w}`,
  preview: `${adj} to'lov ≈ {sum} so'm`,
  firstPayHint: `Kalendardan tanlang: shu kundan boshlab har ${w} to'lanadi.`,
});

export const uzPeriods = {
  day: { ...uzPeriod('kun', 'Kunlik'), note: "To'lov har kuni. Kun to'liq yopilmaguncha keyingi kunga o'tilmaydi.", firstPayHint: "Kalendardan tanlang: shu kundan boshlab har kuni to'lanadi (dam olish kunlari ham)." },
  week: { ...uzPeriod('hafta', 'Haftalik'), note: "To'lov har hafta shu kuni. Hafta to'liq yopilmaguncha keyingi haftaga o'tilmaydi." },
  month: { ...uzPeriod('oy', 'Oylik'), note: "To'lov har oyning belgilangan kunida. Oy to'liq yopilmaguncha keyingi oyga o'tilmaydi." },
};

interface RuForms {
  name: string; pay: string; pays: string;
  /** 1 / 2 / 5 */
  one: string; few: string; many: string;
  abbr: string;
  /** Tartib raqami bilan: «3-й месяц», «за 3-ю неделю», «до 3-го месяца», «к 3-му месяцу» */
  nth: string; acc: string; gen: string;
  thisAcc: string; pluralAcc: string; every: string; last: string; inIt: string; next: string; countOf: string;
}

const ruPeriod = (f: RuForms) => ({
  name: f.name,
  count: `{n} ${f.abbr}`,
  late: [`Просрочка {n} ${f.one}`, `Просрочка {n} ${f.few}`, `Просрочка {n} ${f.many}`] as readonly [string, string, string],
  nth: `{n}-${f.nth}`,
  payment: `${f.pay} платёж`,
  short: f.name,
  listAria: `${f.pays} платежи`,
  cellAria: `{n}-${f.nth}, {sum} сум, {state} — оплатить`,
  payTitle: `Платёж за {n}-${f.acc}`,
  payPartial: `{n}-${f.nth} (частично)`,
  payRange: `Платёж за {from}–{to}-${f.pluralAcc}`,
  payRangePartial: `{from}–{to}-${f.pluralAcc} ({to}-${f.nth} частично)`,
  carryLine: `{sum} сум распределено на {from}–{to}-${f.pluralAcc}`,
  carryOne: `{sum} сум перенесено на {from}-${f.acc}`,
  paidThis: `Оплачено за ${f.thisAcc}`,
  leftThis: `Осталось за ${f.thisAcc}`,
  leftUpTo: `Осталось до {n}-${f.gen}`,
  leftAfterPay: `Останется за ${f.thisAcc}`,
  leftOf: `Останется за {n}-${f.acc}`,
  fifoHint: `Платёж сначала идёт за {n}-${f.acc}, излишек — в следующие.`,
  staysHint: `Остаток останется ${f.inIt} — ${f.next} после полной оплаты.`,
  shiftedOut: `{sum} перенесено на следующие ${f.few === 'месяца' ? 'месяцы' : f.few === 'дня' ? 'дни' : 'недели'}`,
  paidOf: `Оплачено {paid} из {total} ${f.abbr}`,
  ratio: `{paid}/{total} ${f.abbr}`,
  paidCount: `Оплачено ${f.many}`,
  lineSum: `{n} ${f.abbr} × {sum}`,
  term: `Срок (${f.abbr})`,
  countField: `Количество ${f.countOf}`,
  lastN: `${f.last} ({n}-${f.nth.split(' ')[0]}) ${f.nth.split(' ')[1]}`,
  preview: `${f.pay} платёж ≈ {sum} сум`,
  firstPayHint: `Выберите в календаре: с этого дня платёж ${f.every}.`,
});

export const ruPeriods: typeof uzPeriods = {
  day: {
    ...ruPeriod({
      name: 'Ежедневно', pay: 'Ежедневный', pays: 'Ежедневные', one: 'день', few: 'дня', many: 'дней', abbr: 'дн.',
      nth: 'й день', acc: 'й день', gen: 'го дня', thisAcc: 'этот день', pluralAcc: 'й дни', every: 'каждый день',
      last: 'Последний', inIt: 'в этом дне', next: 'следующий день начнётся', countOf: 'дней',
    }),
    note: 'Оплата каждый день. Пока день не закрыт полностью, следующий не начинается.',
    firstPayHint: 'Выберите в календаре: с этого дня платёж каждый день (включая выходные).',
  },
  week: {
    ...ruPeriod({
      name: 'Еженедельно', pay: 'Еженедельный', pays: 'Еженедельные', one: 'неделя', few: 'недели', many: 'недель', abbr: 'нед.',
      nth: 'я неделя', acc: 'ю неделю', gen: 'й недели', thisAcc: 'эту неделю', pluralAcc: 'ю недели', every: 'каждую неделю',
      last: 'Последняя', inIt: 'в этой неделе', next: 'следующая неделя начнётся', countOf: 'недель',
    }),
    note: 'Оплата каждую неделю в этот день. Пока неделя не закрыта полностью, следующая не начинается.',
  },
  month: {
    ...ruPeriod({
      name: 'Ежемесячно', pay: 'Ежемесячный', pays: 'Ежемесячные', one: 'месяц', few: 'месяца', many: 'месяцев', abbr: 'мес.',
      nth: 'й месяц', acc: 'й месяц', gen: 'го месяца', thisAcc: 'этот месяц', pluralAcc: 'й месяцы', every: 'каждый месяц',
      last: 'Последний', inIt: 'в этом месяце', next: 'следующий месяц начнётся', countOf: 'месяцев',
    }),
    note: 'Оплата каждый месяц в установленный день. Пока месяц не закрыт полностью, следующий не начинается.',
  },
};
