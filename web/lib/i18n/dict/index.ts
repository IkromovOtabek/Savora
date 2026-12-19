import type { Locale } from '../config';
import * as common from './common';
import * as catalog from './catalog';
import * as landing from './landing';
import * as auth from './auth';
import * as shell from './shell';
import * as sales from './sales';
import * as stock from './stock';
import * as crm from './crm';
import * as superPanel from './superPanel';
import * as ui from './ui';
import * as importer from './importer';
import * as restaurant from './restaurant';
import * as production from './production';
import * as onboarding from './onboarding';
import * as ecom from './ecom';
import * as menu from './menu';
import * as labels from './labels';
import * as notify from './notify';
import * as reservations from './reservations';
import * as waiterDay from './waiterDay';
import * as cashier from './cashier';
import * as analytics from './analytics';
import * as developers from './developers';
import * as inventoryCount from './inventoryCount';
import * as loyalty from './loyalty';
import * as promos from './promos';
import * as customerCrm from './customerCrm';
import * as loyaltyCard from './loyaltyCard';
import * as instagram from './instagram';

/**
 * Barcha bo'lim lug'atlari. Yangi bo'lim qo'shish: dict/<nom>.ts yarating (uz + ru: typeof uz),
 * shu yerga ikkala tilga ham qo'shing. tests/i18n.test.ts kalit paritetini tekshiradi.
 */
export const dictionaries = {
  uz: {
    common: common.uz,
    catalog: catalog.uz,
    landing: landing.uz,
    auth: auth.uz,
    shell: shell.uz,
    sales: sales.uz,
    stock: stock.uz,
    crm: crm.uz,
    superPanel: superPanel.uz,
    ui: ui.uz,
    importer: importer.uz,
    restaurant: restaurant.uz,
    production: production.uz,
    onboarding: onboarding.uz,
    ecom: ecom.uz,
    menu: menu.uz,
    labels: labels.uz,
    notify: notify.uz,
    reservations: reservations.uz,
    waiterDay: waiterDay.uz,
    cashier: cashier.uz,
    analytics: analytics.uz,
    developers: developers.uz,
    inventoryCount: inventoryCount.uz,
    loyalty: loyalty.uz,
    promos: promos.uz,
    customerCrm: customerCrm.uz,
    loyaltyCard: loyaltyCard.uz,
    instagram: instagram.uz,
  },
  ru: {
    common: common.ru,
    catalog: catalog.ru,
    landing: landing.ru,
    auth: auth.ru,
    shell: shell.ru,
    sales: sales.ru,
    stock: stock.ru,
    crm: crm.ru,
    superPanel: superPanel.ru,
    ui: ui.ru,
    importer: importer.ru,
    restaurant: restaurant.ru,
    production: production.ru,
    onboarding: onboarding.ru,
    ecom: ecom.ru,
    menu: menu.ru,
    labels: labels.ru,
    notify: notify.ru,
    reservations: reservations.ru,
    waiterDay: waiterDay.ru,
    cashier: cashier.ru,
    analytics: analytics.ru,
    developers: developers.ru,
    inventoryCount: inventoryCount.ru,
    loyalty: loyalty.ru,
    promos: promos.ru,
    customerCrm: customerCrm.ru,
    loyaltyCard: loyaltyCard.ru,
    instagram: instagram.ru,
  },
} satisfies Record<Locale, unknown>;

export type Dict = (typeof dictionaries)['uz'];

export function getDictionary(locale: Locale): Dict {
  return dictionaries[locale];
}
