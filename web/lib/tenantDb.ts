import type { Model } from 'mongoose';
import { getBaseConnection } from './db';
import { userSchema, IUser } from './models/tenant/User';
import { branchSchema, IBranch } from './models/tenant/Branch';
import { productSchema, IProduct } from './models/tenant/Product';
import { customerSchema, ICustomer } from './models/tenant/Customer';
import { saleSchema, ISale } from './models/tenant/Sale';
import { creditBankSchema, ICreditBank } from './models/tenant/CreditBank';
import { bankReceiptSchema, IBankReceipt } from './models/tenant/BankReceipt';
import { cashFlowSchema, ICashFlow } from './models/tenant/CashFlow';
import { transferSchema, ITransfer } from './models/tenant/Transfer';
import { auditLogSchema, IAuditLog } from './models/tenant/AuditLog';
import { ledgerEntrySchema, ILedgerEntry } from './models/tenant/LedgerEntry';
import { taskSchema, ITask } from './models/tenant/Task';
import { aiReportSchema, IAiReport } from './models/tenant/AiReport';
import { supplierSchema, ISupplier, supplierEntrySchema, ISupplierEntry } from './models/tenant/Supplier';
import { cashShiftSchema, ICashShift } from './models/tenant/CashShift';
import { stockAdjustmentSchema, IStockAdjustment } from './models/tenant/StockAdjustment';
import { financeCategorySchema, IFinanceCategory } from './models/tenant/FinanceCategory';
import { moneyAccountSchema, IMoneyAccount } from './models/tenant/MoneyAccount';
import { roleSchema, IRole } from './models/tenant/Role';
import { shopSettingsSchema, IShopSettings } from './models/tenant/ShopSettings';
import { productCategorySchema, IProductCategory } from './models/tenant/ProductCategory';
import { brandSchema, IBrand } from './models/tenant/Brand';
import { hallSchema, IHall } from './models/tenant/Hall';
import { tableSchema, ITable } from './models/tenant/Table';
import { kitchenStationSchema, IKitchenStation } from './models/tenant/KitchenStation';
import { orderSchema, IOrder } from './models/tenant/Order';
import { printJobSchema, IPrintJob } from './models/tenant/PrintJob';
import { recipeSchema, IRecipe } from './models/tenant/Recipe';
import { productionOrderSchema, IProductionOrder } from './models/tenant/ProductionOrder';
import { goodsReceiptSchema, IGoodsReceipt } from './models/tenant/GoodsReceipt';
import { purchaseOrderSchema, IPurchaseOrder } from './models/tenant/PurchaseOrder';
import { pieceworkEntrySchema, IPieceworkEntry } from './models/tenant/PieceworkEntry';
import { notificationSchema, INotification } from './models/tenant/Notification';
import { reservationSchema, IReservation } from './models/tenant/Reservation';
import { salesTargetSchema, ISalesTarget } from './models/tenant/SalesTarget';
import { inventoryCountSchema, IInventoryCount } from './models/tenant/InventoryCount';
import { inventoryCountLineSchema, IInventoryCountLine } from './models/tenant/InventoryCountLine';
import { parkedCartSchema, IParkedCart } from './models/tenant/ParkedCart';
import { customerSegmentSchema, ICustomerSegment } from './models/tenant/CustomerSegment';
import { loyaltyEntrySchema, ILoyaltyEntry } from './models/tenant/LoyaltyEntry';
import { promoSchema, IPromo } from './models/tenant/Promo';
import { igConversationSchema, IIgConversation } from './models/tenant/IgConversation';
import { igMessageSchema, IIgMessage } from './models/tenant/IgMessage';

const TENANT_MODELS_VERSION = 37;

type TenantModelsMap = Map<string, ReturnType<typeof registerModels>>;
const globalForTenant = global as unknown as { _savdoproTenantCache?: TenantModelsMap };
if (!globalForTenant._savdoproTenantCache) {
  globalForTenant._savdoproTenantCache = new Map();
}
const tenantCache: TenantModelsMap = globalForTenant._savdoproTenantCache;

function cacheKey(dbName: string) {
  return `${dbName}:v${TENANT_MODELS_VERSION}`;
}

function registerModels(conn: import('mongoose').Connection) {
  const User = (conn.models.User as Model<IUser>) || conn.model<IUser>('User', userSchema);
  const Branch = (conn.models.Branch as Model<IBranch>) || conn.model<IBranch>('Branch', branchSchema);
  const Product = (conn.models.Product as Model<IProduct>) || conn.model<IProduct>('Product', productSchema);
  const Customer = (conn.models.Customer as Model<ICustomer>) || conn.model<ICustomer>('Customer', customerSchema);
  const Sale = (conn.models.Sale as Model<ISale>) || conn.model<ISale>('Sale', saleSchema);
  const CreditBank =
    (conn.models.CreditBank as Model<ICreditBank>) || conn.model<ICreditBank>('CreditBank', creditBankSchema);
  const BankReceipt =
    (conn.models.BankReceipt as Model<IBankReceipt>) || conn.model<IBankReceipt>('BankReceipt', bankReceiptSchema);
  const CashFlow =
    (conn.models.CashFlow as Model<ICashFlow>) || conn.model<ICashFlow>('CashFlow', cashFlowSchema);
  const Transfer =
    (conn.models.Transfer as Model<ITransfer>) || conn.model<ITransfer>('Transfer', transferSchema);
  const AuditLog =
    (conn.models.AuditLog as Model<IAuditLog>) || conn.model<IAuditLog>('AuditLog', auditLogSchema);
  const LedgerEntry =
    (conn.models.LedgerEntry as Model<ILedgerEntry>) || conn.model<ILedgerEntry>('LedgerEntry', ledgerEntrySchema);
  const Task = (conn.models.Task as Model<ITask>) || conn.model<ITask>('Task', taskSchema);
  const AiReport =
    (conn.models.AiReport as Model<IAiReport>) || conn.model<IAiReport>('AiReport', aiReportSchema);
  const Supplier =
    (conn.models.Supplier as Model<ISupplier>) || conn.model<ISupplier>('Supplier', supplierSchema);
  const SupplierEntry =
    (conn.models.SupplierEntry as Model<ISupplierEntry>) || conn.model<ISupplierEntry>('SupplierEntry', supplierEntrySchema);
  const CashShift =
    (conn.models.CashShift as Model<ICashShift>) || conn.model<ICashShift>('CashShift', cashShiftSchema);
  const StockAdjustment =
    (conn.models.StockAdjustment as Model<IStockAdjustment>) || conn.model<IStockAdjustment>('StockAdjustment', stockAdjustmentSchema);
  const FinanceCategory =
    (conn.models.FinanceCategory as Model<IFinanceCategory>) || conn.model<IFinanceCategory>('FinanceCategory', financeCategorySchema);
  const MoneyAccount =
    (conn.models.MoneyAccount as Model<IMoneyAccount>) || conn.model<IMoneyAccount>('MoneyAccount', moneyAccountSchema);
  const Role = (conn.models.Role as Model<IRole>) || conn.model<IRole>('Role', roleSchema);
  const ShopSettings = (conn.models.ShopSettings as Model<IShopSettings>) || conn.model<IShopSettings>('ShopSettings', shopSettingsSchema);
  const ProductCategory =
    (conn.models.ProductCategory as Model<IProductCategory>) || conn.model<IProductCategory>('ProductCategory', productCategorySchema);
  const Brand = (conn.models.Brand as Model<IBrand>) || conn.model<IBrand>('Brand', brandSchema);
  // Restoran (lib/restaurant, docs/RESTORAN_API.md)
  const Hall = (conn.models.Hall as Model<IHall>) || conn.model<IHall>('Hall', hallSchema);
  const Table = (conn.models.Table as Model<ITable>) || conn.model<ITable>('Table', tableSchema);
  const KitchenStation =
    (conn.models.KitchenStation as Model<IKitchenStation>) || conn.model<IKitchenStation>('KitchenStation', kitchenStationSchema);
  const Order = (conn.models.Order as Model<IOrder>) || conn.model<IOrder>('Order', orderSchema);
  const PrintJob = (conn.models.PrintJob as Model<IPrintJob>) || conn.model<IPrintJob>('PrintJob', printJobSchema);
  const Reservation =
    (conn.models.Reservation as Model<IReservation>) || conn.model<IReservation>('Reservation', reservationSchema);
  // Ishlab chiqarish va kirim (lib/production, docs/SEX_API.md)
  const Recipe = (conn.models.Recipe as Model<IRecipe>) || conn.model<IRecipe>('Recipe', recipeSchema);
  const ProductionOrder =
    (conn.models.ProductionOrder as Model<IProductionOrder>) || conn.model<IProductionOrder>('ProductionOrder', productionOrderSchema);
  const GoodsReceipt =
    (conn.models.GoodsReceipt as Model<IGoodsReceipt>) || conn.model<IGoodsReceipt>('GoodsReceipt', goodsReceiptSchema);
  const PurchaseOrder =
    (conn.models.PurchaseOrder as Model<IPurchaseOrder>) || conn.model<IPurchaseOrder>('PurchaseOrder', purchaseOrderSchema);
  const PieceworkEntry =
    (conn.models.PieceworkEntry as Model<IPieceworkEntry>) || conn.model<IPieceworkEntry>('PieceworkEntry', pieceworkEntrySchema);
  // Ilova ichidagi bildirishnomalar (lib/notify.ts)
  const Notification =
    (conn.models.Notification as Model<INotification>) || conn.model<INotification>('Notification', notificationSchema);
  // Sotuv targetlari (lib/reports/targets.ts)
  const SalesTarget =
    (conn.models.SalesTarget as Model<ISalesTarget>) || conn.model<ISalesTarget>('SalesTarget', salesTargetSchema);
  // Inventarizatsiya (sanoq) — lib/inventoryCount
  const InventoryCount =
    (conn.models.InventoryCount as Model<IInventoryCount>) || conn.model<IInventoryCount>('InventoryCount', inventoryCountSchema);
  const InventoryCountLine =
    (conn.models.InventoryCountLine as Model<IInventoryCountLine>) || conn.model<IInventoryCountLine>('InventoryCountLine', inventoryCountLineSchema);
  // Kassa: kechiktirilgan savatchalar (app/actions/parkedCarts.ts)
  const ParkedCart =
    (conn.models.ParkedCart as Model<IParkedCart>) || conn.model<IParkedCart>('ParkedCart', parkedCartSchema);
  const CustomerSegment =
    (conn.models.CustomerSegment as Model<ICustomerSegment>) || conn.model<ICustomerSegment>('CustomerSegment', customerSegmentSchema);
  const LoyaltyEntry =
    (conn.models.LoyaltyEntry as Model<ILoyaltyEntry>) || conn.model<ILoyaltyEntry>('LoyaltyEntry', loyaltyEntrySchema);
  const Promo = (conn.models.Promo as Model<IPromo>) || conn.model<IPromo>('Promo', promoSchema);
  // Instagram Direct (lib/instagram/inbox.ts)
  const IgConversation =
    (conn.models.IgConversation as Model<IIgConversation>) || conn.model<IIgConversation>('IgConversation', igConversationSchema);
  const IgMessage = (conn.models.IgMessage as Model<IIgMessage>) || conn.model<IIgMessage>('IgMessage', igMessageSchema);
  return { conn, User, Branch, Product, Customer, Sale, CreditBank, BankReceipt, CashFlow, Transfer, AuditLog, LedgerEntry, Task, AiReport, Supplier, SupplierEntry, CashShift, StockAdjustment, FinanceCategory, Role, ShopSettings, ProductCategory, Brand, Hall, Table, KitchenStation, Order, PrintJob, Reservation, Recipe, ProductionOrder, GoodsReceipt, PurchaseOrder, PieceworkEntry, Notification, MoneyAccount, SalesTarget, InventoryCount, InventoryCountLine, ParkedCart, IgConversation, IgMessage, CustomerSegment, LoyaltyEntry, Promo };
}

/**
 * Biznes egasi ma'lumotlari — alohida MongoDB database (biznes_<slug>).
 */
export async function getTenantModels(dbName: string) {
  if (!dbName) throw new Error('dbName majburiy');

  const key = cacheKey(dbName);
  const cached = tenantCache.get(key);
  if (cached) return cached;

  const base = await getBaseConnection();
  const conn = base.useDb(dbName, { useCache: false });
  const models = registerModels(conn);
  tenantCache.set(key, models);
  return models;
}

/** Kesh tozalash (test yoki migratsiyadan keyin) */
export function clearTenantModelCache() {
  tenantCache.clear();
}
