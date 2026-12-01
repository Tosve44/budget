// Talks to the Supabase database over its web API, with the project's secret key.
// Only the daily job uses this; the key lives in the GitHub secret SUPABASE_SECRET_KEY.

export const toRow = (it, seenAt) => ({
  id: it.id, store: it.store, name: it.name.slice(0, 300), brand: it.brand?.slice(0, 120) || null,
  price: it.price, old_price: it.oldPrice || null, pct: it.pct ?? null,
  valid_from: it.validFrom || null, valid_to: it.validTo || null,
  size: it.size?.slice(0, 80) || null, url: it.url?.slice(0, 600) || null, image: it.image?.slice(0, 600) || null,
  note: it.note?.slice(0, 200) || null, seen_at: seenAt,
});
export const fromRow = (r) => ({
  id: r.id, store: r.store, name: r.name, brand: r.brand, price: r.price, oldPrice: r.old_price, pct: r.pct,
  validFrom: r.valid_from, validTo: r.valid_to, size: r.size, url: r.url, image: r.image, note: r.note,
});

export function database(url, key, fetchImpl = fetch) {
  const headers = { apikey: key, 'content-type': 'application/json' };
  // Older projects use a JWT "service_role" key, which also goes in the Authorization header.
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`;
  async function call(method, path, body, prefer) {
    const res = await fetchImpl(`${url.replace(/\/$/, '')}/rest/v1/${path}`, {
      method, headers: { ...headers, ...(prefer ? { prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  const KEYS = { sale_alerts_sent: 'user_id,item_id', push_subscriptions: 'endpoint' };
  async function readAll(table, query = '') {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await call('GET', `${table}?${query}${query ? '&' : ''}order=${KEYS[table] || 'id'}&limit=1000&offset=${offset}`);
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }
  return {
    call,
    readAll,
    async saveOffers(items, seenAt) {
      for (let i = 0; i < items.length; i += 500) {
        await call('POST', 'sale_items?on_conflict=id', items.slice(i, i + 500).map((it) => toRow(it, seenAt)), 'resolution=merge-duplicates,return=minimal');
      }
    },
    // Offers a shop no longer lists, from the shops that were read today, and offers that ended.
    async removeOldOffers(stores, seenAt, today) {
      if (stores.length) await call('DELETE', `sale_items?store=in.(${stores.join(',')})&seen_at=lt.${encodeURIComponent(seenAt)}`);
      await call('DELETE', `sale_items?valid_to=lt.${today}`);
    },
    offers: async () => (await readAll('sale_items')).map(fromRow),
    watches: () => readAll('sale_watches', 'deleted=is.false'),
    // Open shopping-list items, as watches of their owner. Before the shopping-list migration is
    // run the table is missing: then there are none.
    async listWatches() {
      try {
        const items = await readAll('shopping_items', 'deleted=is.false&done=is.false&select=id,user_id,name');
        return items.map((it) => ({ id: `list:${it.id}`, user_id: it.user_id, query: it.name, stores: [], max_price: null, list: true }));
      } catch (e) {
        if (/shopping_items|does not exist|PGRST205|42P01/.test(String(e.message))) return [];
        throw e;
      }
    },
    subscriptions: () => readAll('push_subscriptions'),
    async sent() {
      return new Set((await readAll('sale_alerts_sent', 'select=user_id,item_id')).map((r) => `${r.user_id}|${r.item_id}`));
    },
    async markSent(rows) {
      for (let i = 0; i < rows.length; i += 500) {
        await call('POST', 'sale_alerts_sent', rows.slice(i, i + 500), 'return=minimal');
      }
    },
    forgetOldAlerts: (before) => call('DELETE', `sale_alerts_sent?sent_at=lt.${encodeURIComponent(before)}`),
    removeSubscription: (endpoint) => call('DELETE', `push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`),
    async pushKeys() {
      const rows = await call('GET', 'push_keys?id=eq.1');
      return rows[0] || null;
    },
    savePushKeys: (publicKey, privateKey) => call('POST', 'push_keys', { id: 1, public_key: publicKey, private_key: privateKey }, 'return=minimal'),
  };
}
