// The daily sales job (see .github/workflows/sales.yml):
//   1. read every shop's current offers,
//   2. save them in Supabase for the apps,
//   3. tell each person, on their phone, about new offers on things they watch.
//
// Without SUPABASE_URL and SUPABASE_SECRET_KEY it only reads the shops and writes
// sales/out/offers.json, which is handy for checking the shop readers.
import { mkdirSync, writeFileSync } from 'node:fs';
import { collectAll } from './collect.mjs';
import { database } from './db.mjs';
import { planAlerts } from './notify.mjs';

const UA = 'Mozilla/5.0 (compatible; BudgetSaleAlerts/1.0; personal price watch for two people; +https://github.com/Tosve44/budget)';

export async function fetchText(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'sl-SI,sl;q=0.9' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
      return await res.text();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 5000 * i));
    }
  }
}

export const sloToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(now);

// webpush: the "web-push" library (or a stand-in in tests).
export async function runJob({ db, webpush, fetchPage = fetchText, now = new Date(), log = console.log, delay = 1500, stores }) {
  const seenAt = now.toISOString();
  const today = sloToday(now);
  const { items, failed } = await collectAll(fetchPage, { delay, log, stores });
  log(`${items.length} offers in total${failed.length ? `; could not read: ${failed.join(', ')}` : ''}`);
  if (!db) return { items, failed, sent: 0 };

  await db.saveOffers(items, seenAt);
  const read = [...new Set(items.map((it) => it.store))];
  await db.removeOldOffers(read, seenAt, today);

  let keys = await db.pushKeys();
  if (!keys) {
    const k = webpush.generateVAPIDKeys();
    await db.savePushKeys(k.publicKey, k.privateKey);
    keys = { public_key: k.publicKey, private_key: k.privateKey };
    log('Made the key pair for phone notifications.');
  }
  webpush.setVapidDetails('https://github.com/Tosve44/budget', keys.public_key, keys.private_key);

  const [offers, watches, listed, subs, sent] = await Promise.all([db.offers(), db.watches(), db.listWatches(), db.subscriptions(), db.sent()]);
  const plans = planAlerts({ items: offers, watches: [...watches, ...listed], sent, today });
  let delivered = 0;
  const marked = [];
  for (const plan of plans) {
    const phones = subs.filter((s) => s.user_id === plan.userId);
    if (!phones.length) continue; // no phone allowed notifications yet: tell them once one does
    let ok = false;
    for (const s of phones) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title: plan.title, body: plan.body, url: plan.url, tag: 'sales' }), { TTL: 12 * 3600 });
        ok = true;
        delivered++;
      } catch (e) {
        // 404/410: the phone turned notifications off or the app was removed.
        if (e.statusCode === 404 || e.statusCode === 410) { await db.removeSubscription(s.endpoint); log('Removed a phone that no longer takes notifications.'); }
        else log(`Could not notify a phone: ${e.statusCode || ''} ${e.message}`);
      }
    }
    if (ok) marked.push(...plan.itemIds.map((item_id) => ({ user_id: plan.userId, item_id, sent_at: seenAt })));
  }
  await db.markSent(marked);
  const monthsAgo = new Date(now.getTime() - 60 * 86400000).toISOString();
  await db.forgetOldAlerts(monthsAgo);
  log(`Sent ${delivered} notification(s) about ${marked.length} offer(s).`);
  return { items, failed, sent: delivered, plans };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  // Half a setup means a secret is missing or misnamed: say so loudly instead of quietly not saving.
  if (!url !== !key) {
    console.error(`Not saving: ${url ? 'SUPABASE_SECRET_KEY' : 'SUPABASE_URL'} is empty. Check the repository secrets.`);
    process.exit(1);
  }
  const db = url && key ? database(url, key) : null;
  console.log(db ? `Saving to ${new URL(url).host}` : 'Only reading (nothing is saved or sent)');
  const webpush = db ? (await import('web-push')).default : null;
  const out = await runJob({ db, webpush });
  mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
  writeFileSync(new URL('./out/offers.json', import.meta.url), JSON.stringify(out.items, null, 1));
  const byStore = Object.groupBy(out.items, (it) => it.store);
  for (const [s, list] of Object.entries(byStore)) console.log(`  ${s}: ${list.length}`);
  // Every shop failing means something is wrong (network, or all layouts changed): fail the run so GitHub emails.
  if (!out.items.length || out.failed.length >= 2) process.exitCode = 1;
}
