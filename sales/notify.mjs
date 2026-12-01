// Decides who gets told about which offers. Pure logic, no internet, so it is easy to test.
import { watchMatches, STORE_NAMES } from './match.js';

const euro = (c) => `€${(c / 100).toFixed(2)}`;
const day = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`; };

// One line about an offer: "Mleta kava Barcaffe 1 kg €18.99 (−20%) at Mercator, until 8 Dec".
export function offerLine(it) {
  const name = it.brand && !it.name.toLowerCase().includes(it.brand.toLowerCase()) ? `${it.brand} ${it.name}` : it.name;
  const pct = it.pct ? ` (−${it.pct}%)` : '';
  const when = it.validTo ? `, until ${day(it.validTo)}` : it.validFrom ? `, from ${day(it.validFrom)}` : '';
  return `${name} ${euro(it.price)}${pct} at ${STORE_NAMES[it.store] || it.store}${when}`;
}

// The offers worth announcing today: still running, and not starting more than a week from now.
export function currentOffers(items, today) {
  const week = new Date(`${today}T12:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const soon = week.toISOString().slice(0, 10);
  return items.filter((it) => (!it.validTo || it.validTo >= today) && (!it.validFrom || it.validFrom <= soon));
}

// watches: [{ id, user_id, query, stores, max_price, deleted, list? }] (list = from the shopping list)
// sent: Set of "<user_id>|<item_id>" already announced.
// Returns [{ userId, itemIds: [...], title, body, url }] — one notification per person.
export function planAlerts({ items, watches, sent, today }) {
  const offers = currentOffers(items, today);
  const byUser = new Map();
  for (const w of watches) {
    if (w.deleted || !w.query?.trim()) continue;
    const watch = { query: w.query, stores: w.stores || [], maxPrice: w.max_price || null };
    for (const it of offers) {
      if (sent.has(`${w.user_id}|${it.id}`) || !watchMatches(watch, it, today)) continue;
      if (!byUser.has(w.user_id)) byUser.set(w.user_id, new Map());
      const found = byUser.get(w.user_id);
      const had = found.get(it.id);
      if (!had) found.set(it.id, { item: it, query: w.query, list: !!w.list });
      else if (w.list) had.list = true; // on the shopping list: say so
    }
  }
  const plans = [];
  for (const [userId, found] of byUser) {
    const list = [...found.values()].sort((a, b) => (b.item.pct || 0) - (a.item.pct || 0));
    const first = list[0];
    const allList = list.every((x) => x.list);
    const title = list.length === 1
      ? (first.list ? `On your shopping list, on sale: ${first.query}` : `On sale: ${first.query}`)
      : allList ? `${list.length} things on your shopping list are on sale` : `${list.length} things you watch are on sale`;
    // Shopping-list items first: those are being bought now.
    list.sort((a, b) => (b.list ? 1 : 0) - (a.list ? 1 : 0));
    const lines = list.slice(0, 3).map((x) => offerLine(x.item));
    if (list.length > 3) lines.push(`and ${list.length - 3} more`);
    plans.push({ userId, itemIds: list.map((x) => x.item.id), title, body: lines.join('\n'), url: './#sales' });
  }
  return plans;
}
