import type { Model } from 'mongoose';
import { getBaseConnection } from './db';
import { organizationSchema, IOrganization } from './models/master/Organization';
import { superAdminSchema, ISuperAdmin } from './models/master/SuperAdmin';
import { platformSettingsSchema, IPlatformSettings } from './models/master/PlatformSettings';
import { reviewSchema, IReview } from './models/master/Review';
import { paymentRequestSchema, IPaymentRequest } from './models/master/PaymentRequest';
import { siteVisitSchema, ISiteVisit } from './models/master/SiteVisit';
import { imeiBlacklistSchema, IImeiBlacklist } from './models/master/ImeiBlacklist';
import { barcodeCatalogSchema, IBarcodeCatalog } from './models/master/BarcodeCatalog';
import { telegramAccountSchema, ITelegramAccount } from './models/master/TelegramAccount';
import { userDirectorySchema, IUserDirectory } from './models/master/UserDirectory';
import { securityEventSchema, ISecurityEvent } from './models/master/SecurityEvent';
import { systemLogSchema, ISystemLog } from './models/master/SystemLog';
import { cronRunSchema, ICronRun } from './models/master/CronRun';
import { pushDeviceSchema, IPushDevice } from './models/master/PushDevice';
import { marketListingSchema, IMarketListing } from './models/master/MarketListing';
import { buyerSchema, IBuyer } from './models/master/Buyer';
import { tgSignupSchema, ITgSignup } from './models/master/TgSignup';
import { demoRequestSchema, IDemoRequest } from './models/master/DemoRequest';
import { marketOrderSchema, IMarketOrder } from './models/master/MarketOrder';
import { apiKeySchema, IApiKey } from './models/master/ApiKey';
import { webhookEndpointSchema, IWebhookEndpoint } from './models/master/WebhookEndpoint';
import { webhookDeliverySchema, IWebhookDelivery } from './models/master/WebhookDelivery';
import { tgLoyaltyLinkSchema, ITgLoyaltyLink } from './models/master/TgLoyaltyLink';
import { instagramAccountSchema, IInstagramAccount } from './models/master/InstagramAccount';

/** Master DB modellari (Organization, SuperAdmin, Review) */
export async function getMasterModels() {
  const conn = await getBaseConnection();
  const Organization =
    (conn.models.Organization as Model<IOrganization>) ||
    conn.model<IOrganization>('Organization', organizationSchema);
  const SuperAdmin =
    (conn.models.SuperAdmin as Model<ISuperAdmin>) ||
    conn.model<ISuperAdmin>('SuperAdmin', superAdminSchema);
  const PlatformSettings =
    (conn.models.PlatformSettings as Model<IPlatformSettings>) ||
    conn.model<IPlatformSettings>('PlatformSettings', platformSettingsSchema);
  const Review =
    (conn.models.Review as Model<IReview>) ||
    conn.model<IReview>('Review', reviewSchema);
  const PaymentRequest =
    (conn.models.PaymentRequest as Model<IPaymentRequest>) ||
    conn.model<IPaymentRequest>('PaymentRequest', paymentRequestSchema);
  const SiteVisit =
    (conn.models.SiteVisit as Model<ISiteVisit>) ||
    conn.model<ISiteVisit>('SiteVisit', siteVisitSchema);
  const ImeiBlacklist =
    (conn.models.ImeiBlacklist as Model<IImeiBlacklist>) ||
    conn.model<IImeiBlacklist>('ImeiBlacklist', imeiBlacklistSchema);
  const BarcodeCatalog =
    (conn.models.BarcodeCatalog as Model<IBarcodeCatalog>) ||
    conn.model<IBarcodeCatalog>('BarcodeCatalog', barcodeCatalogSchema);
  const TelegramAccount =
    (conn.models.TelegramAccount as Model<ITelegramAccount>) ||
    conn.model<ITelegramAccount>('TelegramAccount', telegramAccountSchema);
  const UserDirectory =
    (conn.models.UserDirectory as Model<IUserDirectory>) ||
    conn.model<IUserDirectory>('UserDirectory', userDirectorySchema);
  // Monitoring: xavfsizlik hodisalari, server xatolari, cron tarixi
  const SecurityEvent =
    (conn.models.SecurityEvent as Model<ISecurityEvent>) ||
    conn.model<ISecurityEvent>('SecurityEvent', securityEventSchema);
  const SystemLog =
    (conn.models.SystemLog as Model<ISystemLog>) ||
    conn.model<ISystemLog>('SystemLog', systemLogSchema);
  const CronRun =
    (conn.models.CronRun as Model<ICronRun>) ||
    conn.model<ICronRun>('CronRun', cronRunSchema);
  // Mobil ilova push tokenlari (lib/push.ts)
  const PushDevice =
    (conn.models.PushDevice as Model<IPushDevice>) ||
    conn.model<IPushDevice>('PushDevice', pushDeviceSchema);
  // E-commerce (lib/ecom): ochiq katalog, xaridorlar, buyurtmalar
  const MarketListing =
    (conn.models.MarketListing as Model<IMarketListing>) ||
    conn.model<IMarketListing>('MarketListing', marketListingSchema);
  const Buyer =
    (conn.models.Buyer as Model<IBuyer>) ||
    conn.model<IBuyer>('Buyer', buyerSchema);
  const MarketOrder =
    (conn.models.MarketOrder as Model<IMarketOrder>) ||
    conn.model<IMarketOrder>('MarketOrder', marketOrderSchema);
  // Telegram orqali ro'yxatdan o'tish (lib/tgSignup.ts) — qisqa muddatli, TTL bilan o'chadi
  const TgSignup =
    (conn.models.TgSignup as Model<ITgSignup>) ||
    conn.model<ITgSignup>('TgSignup', tgSignupSchema);
  // Landing «Demo olish» so'rovlari (app/actions/demoRequest.ts)
  const DemoRequest =
    (conn.models.DemoRequest as Model<IDemoRequest>) ||
    conn.model<IDemoRequest>('DemoRequest', demoRequestSchema);
  // Ochiq REST API v1 va webhooklar (lib/api, lib/webhooks)
  const ApiKey =
    (conn.models.ApiKey as Model<IApiKey>) ||
    conn.model<IApiKey>('ApiKey', apiKeySchema);
  const WebhookEndpoint =
    (conn.models.WebhookEndpoint as Model<IWebhookEndpoint>) ||
    conn.model<IWebhookEndpoint>('WebhookEndpoint', webhookEndpointSchema);
  const WebhookDelivery =
    (conn.models.WebhookDelivery as Model<IWebhookDelivery>) ||
    conn.model<IWebhookDelivery>('WebhookDelivery', webhookDeliverySchema);
  // Do'kon mijozlarining Telegram sodiqlik kartasi (lib/loyaltyCard.ts)
  const TgLoyaltyLink =
    (conn.models.TgLoyaltyLink as Model<ITgLoyaltyLink>) ||
    conn.model<ITgLoyaltyLink>('TgLoyaltyLink', tgLoyaltyLinkSchema);
  // Instagram ulanishlari (lib/instagram) — webhook akkaunt id bo'yicha do'konni topadi
  const InstagramAccount =
    (conn.models.InstagramAccount as Model<IInstagramAccount>) ||
    conn.model<IInstagramAccount>('InstagramAccount', instagramAccountSchema);
  return {
    conn, Organization, SuperAdmin, PlatformSettings, Review, PaymentRequest, SiteVisit, ImeiBlacklist, BarcodeCatalog,
    TelegramAccount, UserDirectory, SecurityEvent, SystemLog, CronRun, PushDevice, MarketListing, Buyer, MarketOrder, TgSignup, DemoRequest,
    InstagramAccount, ApiKey, WebhookEndpoint, WebhookDelivery, TgLoyaltyLink,
  };
}
