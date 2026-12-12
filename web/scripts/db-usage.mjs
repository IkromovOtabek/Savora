/**
 * Atlas'dagi bazalar va kolleksiyalar sonini ko'rsatadi (FAQAT O'QISH — hech narsa o'zgartirmaydi).
 * Har bir biznes_* bazasi qaysi do'konga tegishli, holati, sotuvlar soni va oxirgi sotuv sanasi.
 * node --env-file=.env scripts/db-usage.mjs
 */
import mongoose from 'mongoose';

const URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017';
const MASTER = process.env.MASTER_DB_NAME || 'savdopro_master';
const SYSTEM = new Set(['admin', 'local', 'config']);

const d = (x) => (x ? new Date(x).toISOString().slice(0, 10) : '—');

async function main() {
  const conn = await mongoose.createConnection(URI, { dbName: MASTER }).asPromise();
  const client = conn.getClient();
  const { databases } = await client.db('admin').admin().listDatabases();
  const orgs = await conn.collection('organizations')
    .find({}, { projection: { name: 1, slug: 1, dbName: 1, status: 1, createdAt: 1, expiresAt: 1, 'plan.tier': 1, 'plan.isTrial': 1 } })
    .toArray();
  const byDb = new Map(orgs.map((o) => [o.dbName, o]));

  const rows = [];
  let total = 0;
  for (const info of databases) {
    if (SYSTEM.has(info.name)) continue;
    const db = client.db(info.name);
    const cols = await db.listCollections({}, { nameOnly: true }).toArray();
    total += cols.length;
    const names = new Set(cols.map((c) => c.name));
    let sales = '—', lastSale = '—', users = '—';
    if (names.has('sales')) {
      sales = await db.collection('sales').estimatedDocumentCount();
      const last = await db.collection('sales').find({}, { projection: { createdAt: 1 } }).sort({ _id: -1 }).limit(1).toArray();
      lastSale = d(last[0]?.createdAt ?? last[0]?._id?.getTimestamp?.());
    }
    if (names.has('users')) users = await db.collection('users').estimatedDocumentCount();
    const o = byDb.get(info.name);
    rows.push({
      db: info.name,
      kolleksiya: cols.length,
      MB: +(info.sizeOnDisk / 1048576).toFixed(1),
      dokon: o ? `${o.name} (${o.slug})` : info.name === MASTER ? '[MASTER]' : '!! DO\'KONI YO\'Q',
      holat: o?.status ?? '—',
      tarif: o ? `${o.plan?.tier ?? '?'}${o.plan?.isTrial ? ' sinov' : ''}` : '—',
      ochilgan: d(o?.createdAt),
      tugash: d(o?.expiresAt),
      userlar: users,
      sotuvlar: sales,
      oxirgiSotuv: lastSale,
    });
  }
  rows.sort((a, b) => (a.oxirgiSotuv > b.oxirgiSotuv ? 1 : -1));
  console.table(rows);
  console.log(`Jami kolleksiya: ${total} / 500 · bazalar: ${rows.length} · do'konlar: ${orgs.length}`);
  const orphanOrgs = orgs.filter((o) => !databases.some((x) => x.name === o.dbName));
  if (orphanOrgs.length) console.log('Bazasi yo\'q do\'konlar:', orphanOrgs.map((o) => o.slug).join(', '));
  await conn.close();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
