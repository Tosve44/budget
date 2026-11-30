// The Shopping tab: your shopping list, what you watch, which of it is on sale now, and phone notifications.
// Offers come from the daily job (sales/run.mjs) through the Supabase table sale_items.
// Watches are kept on this phone and, when signed in, in the account (sale_watches), so the
// daily job can notify you and your other devices show the same list.
import { findMatches, matches, normalize, STORE_NAMES } from './sales/match.js';

const KEY = 'budget.sales.watches';
const OFFER_COLUMNS = 'id,store,name,brand,price,old_price,pct,valid_from,valid_to,size,url,note,seen_at';
export const SHOPS = ['lidl', 'mercator', 'hofer', 'tus'];
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());
const rid = () => `w_${(crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '').slice(0, 16)}`;

export class Sales {
  constructor(getSync) {
    this.getSync = getSync; // () => the Sync object, or null when the app isn't set up for the cloud
    this.all = this.read();
    this.offers = null; // null = not loaded yet
    this.offersAt = 0;
    this.updatedAt = null; // when the daily job last saw the offers
    this.error = null;
    this.listeners = new Set();
    this.list = new ShoppingList(this);
  }
  onChange(fn) { this.listeners.add(fn); }
  emit() { this.listeners.forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } }); }

  // ---------- watches ----------
  read() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  write() { try { localStorage.setItem(KEY, JSON.stringify(this.all)); } catch {} }
  watches() { return this.all.filter((w) => !w.deleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  add(query, stores = []) {
    const q = String(query || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!normalize(q)) return null;
    const same = this.watches().find((w) => normalize(w.query) === normalize(q));
    if (same) return same;
    const now = new Date().toISOString();
    const w = { id: rid(), query: q, stores, maxPrice: null, deleted: false, createdAt: now, updatedAt: now, dirty: true };
    this.all.push(w);
    this.saved();
    return w;
  }
  update(id, patch) {
    const w = this.all.find((x) => x.id === id);
    if (!w) return;
    if (patch.query !== undefined) {
      const q = String(patch.query).trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!normalize(q)) return;
      patch = { ...patch, query: q };
    }
    Object.assign(w, patch, { updatedAt: new Date().toISOString(), dirty: true });
    this.saved();
  }
  remove(id) { this.update(id, { deleted: true }); }
  saved() { this.write(); this.emit(); this.pushCloud().catch(() => {}); }

  cloud() {
    const s = this.getSync();
    return s?.connected && s.meta?.userId ? s : null;
  }
  // Sends this phone's changes to the account. Quietly waits for the next try when offline.
  async pushCloud() {
    const s = this.cloud();
    const dirty = this.all.filter((w) => w.dirty);
    if (!s || !dirty.length) return;
    const rows = dirty.map((w) => ({ id: w.id, user_id: s.meta.userId, query: w.query, stores: w.stores || [], max_price: w.maxPrice || null, deleted: !!w.deleted, created_at: w.createdAt, updated_at: w.updatedAt }));
    const { error } = await s.client.from('sale_watches').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
    for (const w of dirty) if (rows.find((r) => r.id === w.id)?.updated_at === w.updatedAt) delete w.dirty;
    this.write();
  }
  // Pulls at most every 30 seconds (the tab is drawn often).
  refresh() {
    if (Date.now() - (this.pulledAt || 0) < 30000) return;
    this.pulledAt = Date.now();
    this.pullCloud().catch((e) => console.warn('sales', e));
  }
  // Gets the account's watches and shopping list (changes from other devices). Newest change wins.
  async pullCloud() {
    const s = this.cloud();
    if (!s) return;
    // A missing table (shopping-list migration not run yet) must not stop the watches.
    await this.list.pullCloud().catch((e) => console.warn('shopping list', e));
    const { data, error } = await s.client.from('sale_watches').select('id,query,stores,max_price,deleted,created_at,updated_at');
    if (error) throw error;
    let changed = false;
    for (const r of data || []) {
      const mine = this.all.find((w) => w.id === r.id);
      const theirs = { id: r.id, query: r.query, stores: r.stores || [], maxPrice: r.max_price, deleted: r.deleted, createdAt: r.created_at, updatedAt: r.updated_at };
      if (!mine) { this.all.push(theirs); changed = true; }
      else if (!mine.dirty && new Date(r.updated_at) > new Date(mine.updatedAt)) { Object.assign(mine, theirs); changed = true; }
    }
    // Watches added on this phone before signing in go to the account too.
    for (const w of this.all) if (!data.some((r) => r.id === w.id)) w.dirty = true;
    this.write();
    if (changed) this.emit();
    await this.pushCloud();
  }

  // ---------- offers ----------
  async loadOffers({ force = false } = {}) {
    const s = this.getSync();
    if (!s) { this.error = 'offline-mode'; return; }
    if (!force && this.offers && Date.now() - this.offersAt < 30 * 60000) return;
    // After a failure, wait a minute before trying again on its own (a tap on "Try again" is immediate).
    if (!force && this.error && Date.now() - this.errorAt < 60000) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const all = [];
        for (let from = 0; from < 20000; from += 1000) {
          const { data, error } = await s.client.from('sale_items').select(OFFER_COLUMNS).order('id').range(from, from + 999);
          if (error) throw error;
          all.push(...data);
          if (data.length < 1000) break;
        }
        const day = today();
        this.offers = all.map((r) => ({ id: r.id, store: r.store, name: r.name, brand: r.brand, price: r.price, oldPrice: r.old_price, pct: r.pct, validFrom: r.valid_from, validTo: r.valid_to, size: r.size, url: r.url, note: r.note }))
          .filter((it) => !it.validTo || it.validTo >= day);
        this.updatedAt = all.reduce((m, r) => (r.seen_at > m ? r.seen_at : m), '') || null;
        this.offersAt = Date.now();
        this.error = null;
      } catch (e) {
        this.error = e?.message || String(e);
        this.errorAt = Date.now();
      } finally {
        this.loading = null;
        this.emit();
      }
    })();
    return this.loading;
  }
  matches() {
    if (!this.offers) return [];
    return findMatches(this.watches().map((w) => ({ ...w, stores: w.stores || [] })), this.offers, today());
  }

  // ---------- notifications ----------
  pushSupport() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      // iPhone: only apps added to the Home Screen may notify.
      const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
      return iphone && !navigator.standalone ? 'home-screen' : 'unsupported';
    }
    return 'ok';
  }
  async pushState() {
    if (this.pushSupport() !== 'ok') return this.pushSupport();
    if (Notification.permission === 'denied') return 'denied';
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub ? 'on' : 'off';
  }
  // Must run from a tap (iPhone asks for permission only then).
  async enablePush() {
    const s = this.cloud();
    if (!s) throw new Error('Sign in (Settings > Sync) first, so the alerts know where to go.');
    const { data: key, error } = await s.client.rpc('push_public_key');
    if (error) throw error;
    if (!key) throw new Error('Notifications start after the first daily update of the offers. Try again tomorrow.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Notifications are not allowed. Allow them for Budget in the phone settings.');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const serverKey = base64ToBytes(key);
    if (serverKey.length !== 65) throw new Error('The notification key in the database is not valid.');
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey });
    const j = sub.toJSON();
    const { error: e2 } = await s.client.from('push_subscriptions').upsert({ endpoint: j.endpoint, user_id: s.meta.userId, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
    if (e2) throw e2;
  }
  async disablePush() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    const s = this.cloud();
    if (s) await s.client.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
    await sub.unsubscribe();
  }
}

// ---------- shopping list ----------
// Each person's own list: kept on this phone and, when signed in, in the account
// (shopping_items), so the person's other devices show it and the daily job can tell them when
// something on it is on sale. Items are never deleted, only marked deleted (other devices learn).
const LIST_KEY = 'budget.shopping.list';
const lid = () => rid().replace(/^w_/, 's_');
export class ShoppingList {
  constructor(sales) {
    this.sales = sales;
    try { const v = JSON.parse(localStorage.getItem(LIST_KEY) || '[]'); this.all = Array.isArray(v) ? v : []; } catch { this.all = []; }
  }
  write() { try { localStorage.setItem(LIST_KEY, JSON.stringify(this.all)); } catch {} }
  saved() { this.write(); this.sales.emit(); this.pushCloud().catch(() => {}); }
  items() { return this.all.filter((i) => !i.deleted && !i.done).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
  bought() { return this.all.filter((i) => !i.deleted && i.done).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  // Adds an item; the same thing twice is one item (a bought one goes back on the list).
  add(name) {
    const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!normalize(n)) return null;
    const same = this.all.find((i) => !i.deleted && normalize(i.name) === normalize(n));
    if (same) { if (same.done) this.update(same.id, { done: false }); return same; }
    const now = new Date().toISOString();
    const it = { id: lid(), name: n, qty: null, done: false, deleted: false, createdAt: now, updatedAt: now, dirty: true };
    this.all.push(it);
    this.saved();
    return it;
  }
  update(id, patch) {
    const it = this.all.find((x) => x.id === id);
    if (!it) return;
    if (patch.name !== undefined) {
      const n = String(patch.name).trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!normalize(n)) return;
      patch = { ...patch, name: n };
    }
    if (patch.qty !== undefined) patch = { ...patch, qty: String(patch.qty || '').trim().slice(0, 40) || null };
    // Never earlier than the last change, even if this device's clock is behind.
    const t = new Date(Math.max(Date.now(), new Date(it.updatedAt).getTime() + 1)).toISOString();
    Object.assign(it, patch, { updatedAt: t, dirty: true });
    this.saved();
  }
  toggle(id) { const it = this.all.find((x) => x.id === id); if (it) this.update(id, { done: !it.done }); }
  remove(id) { this.update(id, { deleted: true }); }
  clearBought() { for (const it of this.bought()) Object.assign(it, { deleted: true, updatedAt: new Date().toISOString(), dirty: true }); this.saved(); }
  // Offers for an item, best deal first.
  offersFor(it) {
    if (!this.sales.offers) return [];
    const day = today();
    return this.sales.offers.filter((o) => (!o.validTo || o.validTo >= day) && matches(it.name, o))
      .sort((a, b) => (b.pct || 0) - (a.pct || 0) || a.price - b.price);
  }
  async pushCloud() {
    const s = this.sales.cloud();
    const dirty = this.all.filter((i) => i.dirty);
    if (!s || !dirty.length) return;
    const rows = dirty.map((i) => ({ id: i.id, user_id: s.meta.userId, name: i.name, qty: i.qty || null, done: !!i.done, deleted: !!i.deleted, created_at: i.createdAt, updated_at: i.updatedAt }));
    const { error } = await s.client.from('shopping_items').upsert(rows, { onConflict: 'id' });
    if (error) throw error;
    for (const i of dirty) if (rows.find((r) => r.id === i.id)?.updated_at === i.updatedAt) delete i.dirty;
    this.write();
  }
  async pullCloud() {
    const s = this.sales.cloud();
    if (!s) return;
    const { data, error } = await s.client.from('shopping_items').select('id,name,qty,done,deleted,created_at,updated_at');
    if (error) throw error;
    let changed = false;
    for (const r of data || []) {
      const mine = this.all.find((i) => i.id === r.id);
      const theirs = { id: r.id, name: r.name, qty: r.qty, done: r.done, deleted: r.deleted, createdAt: r.created_at, updatedAt: r.updated_at };
      if (!mine) { this.all.push(theirs); changed = true; }
      else if (!mine.dirty && new Date(r.updated_at) > new Date(mine.updatedAt)) { Object.assign(mine, theirs); changed = true; }
    }
    for (const i of this.all) if (!data.some((r) => r.id === i.id)) i.dirty = true;
    this.write();
    if (changed) this.sales.emit();
    await this.pushCloud();
  }
}

function base64ToBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

// ---------- the screen ----------
const shopName = (s) => STORE_NAMES[s] || s;
function dateLabel(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
function when(it) {
  const day = today();
  if (it.validFrom && it.validFrom > day) return `from ${dateLabel(it.validFrom)}`;
  if (it.validTo) return it.validTo === day ? 'last day today' : `until ${dateLabel(it.validTo)}`;
  return '';
}

export function renderSales(view, { sales, state, esc, money, toast, openSheet, rerender }) {
  const ui = state.salesUi || (state.salesUi = { query: '', shop: null, open: null });
  const watches = sales.watches();
  const found = sales.matches();
  const countFor = (id) => found.find((f) => f.watch.id === id)?.items.length || 0;

  const offerRow = (it) => `<li class="price-row offer-row"><a class="offer-link" ${it.url ? `href="${esc(it.url)}" target="_blank" rel="noopener"` : ''}>
      <div class="price-main"><div class="tx-cat">${esc(it.brand && !normalize(it.name).includes(normalize(it.brand)) ? `${it.brand} ${it.name}` : it.name)}</div>
        <div class="tx-meta">${esc(shopName(it.store))}${when(it) ? ` · ${esc(when(it))}` : ''}${it.size ? ` · ${esc(it.size)}` : ''}${it.note ? ` · ${esc(it.note)}` : ''}</div></div>
      <div class="price-right"><div class="tx-amt">${money(it.price)}</div>
        ${it.oldPrice ? `<s class="old-price">${money(it.oldPrice)}</s>` : ''}${it.pct ? `<span class="badge down">−${it.pct}%</span>` : ''}</div>
    </a></li>`;

  const loading = sales.offers === null && !sales.error;
  let onSale;
  if (sales.error === 'offline-mode') onSale = '<p class="empty-note">Offers need the internet connection of the app (Settings > Sync).</p>';
  else if (sales.error && !sales.offers) onSale = `<p class="empty-note">Could not load the offers. Check the internet connection. <button class="link-btn" id="salesRetry">Try again</button></p>`;
  else if (loading) onSale = '<p class="empty-note" id="salesLoading">Loading this week\'s offers…</p>';
  else if (!watches.length) onSale = '<p class="empty-note">Add something to watch above, and its offers show up here.</p>';
  else {
    const groups = found.filter((f) => f.items.length);
    onSale = groups.length
      ? groups.map((f) => `<h3 class="offer-group">${esc(f.watch.query)} <small>${f.items.length}</small></h3>
          <ul class="tx-list">${f.items.slice(0, ui.open === f.watch.id ? 100 : 5).map(offerRow).join('')}</ul>
          ${f.items.length > 5 && ui.open !== f.watch.id ? `<button class="link-btn" data-more="${esc(f.watch.id)}">Show all ${f.items.length}</button>` : ''}`).join('')
      : `<p class="empty-note">Nothing you watch is on sale right now. You'll get a notification when it is${sales.cloud() ? '' : ' (after signing in)'}.</p>`;
  }

  // Search all offers.
  const q = ui.query.trim();
  const browse = q.length >= 2 && sales.offers
    ? sales.offers.filter((it) => (!ui.shop || it.store === ui.shop) && matches(q, it)).sort((a, b) => (b.pct || 0) - (a.pct || 0)).slice(0, 50)
    : null;

  // Shopping list, with what is on sale for each item.
  const list = sales.list;
  const open = list.items();
  const bought = list.bought();
  const saleLine = (it) => {
    const offers = list.offersFor(it);
    if (!offers.length) return '';
    const b = offers[0];
    return `<button type="button" class="list-sale" data-sale="${esc(it.id)}" aria-expanded="${ui.sale === it.id}">On sale: ${money(b.price)}${b.pct ? ` (−${b.pct}%)` : ''} at ${esc(shopName(b.store))}${offers.length > 1 ? ` · ${offers.length} offers` : ''}</button>`;
  };
  const listRow = (it) => `<li class="list-item${it.done ? ' done' : ''}">
      <button class="list-check" data-done="${esc(it.id)}" aria-pressed="${!!it.done}" aria-label="${it.done ? 'Put back on the list' : 'Bought'}: ${esc(it.name)}">${it.done ? '✓' : ''}</button>
      <span class="list-text"><span class="list-name">${esc(it.name)}</span>${it.qty ? ` <span class="list-qty">${esc(it.qty)}</span>` : ''}${it.done ? '' : saleLine(it)}</span>
      <button class="list-del" data-del="${esc(it.id)}" aria-label="Remove ${esc(it.name)}">×</button>
    </li>`;
  const shown = ui.sale ? list.all.find((i) => i.id === ui.sale && !i.deleted) : null;

  view.innerHTML = `
    <section class="card" id="listCard"><h2>Shopping list</h2>
      <form id="listForm" class="watch-form">
        <input id="listInput" type="text" maxlength="80" autocomplete="off" enterkeyhint="done" aria-label="Add to the shopping list" placeholder="e.g. mlijeko, kafa, banane" value="${esc(ui.listDraft || '')}">
        <button class="chip chip-add" type="submit" id="listAdd">Add</button>
      </form>
      ${open.length ? `<ul class="shop-list" id="listOpen">${open.map(listRow).join('')}</ul>` : '<p class="empty-note" id="listEmpty">Nothing on the list. Add what you need: you\'ll see right away if a shop has it on sale.</p>'}
      ${shown ? `<div class="list-offers" id="listOffers"><h3 class="offer-group">${esc(shown.name)} <small>${list.offersFor(shown).length}</small></h3>
        <ul class="tx-list">${list.offersFor(shown).slice(0, 10).map(offerRow).join('')}</ul></div>` : ''}
      ${bought.length ? `<h3 class="offer-group">Bought <small>${bought.length}</small></h3><ul class="shop-list" id="listBought">${bought.slice(0, 30).map(listRow).join('')}</ul>
        <button class="link-btn" id="listClear">Clear bought items</button>` : ''}
      ${sales.offers === null && !sales.error && open.length ? '<p class="note">Checking the offers…</p>' : ''}
    </section>
    <section class="card"><h2>Watch list</h2>
      <form id="watchForm" class="watch-form">
        <input id="watchInput" type="text" maxlength="80" autocomplete="off" enterkeyhint="done" aria-label="What to watch" placeholder="e.g. kafa, pelene, Milka" value="${esc(ui.draft || '')}">
        <button class="chip chip-add" type="submit">Add</button>
      </form>
      ${watches.length ? `<ul class="watch-list">${watches.map((w) => `<li><button class="watch" data-watch="${esc(w.id)}">
          <span class="watch-q">${esc(w.query)}</span>
          <span class="watch-meta">${w.stores?.length ? esc(w.stores.map(shopName).join(', ')) : 'all shops'}${w.maxPrice ? ` · up to ${money(w.maxPrice)}` : ''}</span>
          ${sales.offers ? `<span class="badge ${countFor(w.id) ? 'down' : 'same'}">${countFor(w.id) || 'none'} on sale</span>` : ''}
        </button></li>`).join('')}</ul>` : ''}
      <p class="note">Words in Bosnian, Croatian or Serbian work too: "kafa" finds "kava", "pelene" finds "plenice".</p>
    </section>
    <section class="card"><h2>On sale now</h2>${onSale}</section>
    <section class="card" id="pushCard"><h2>Notifications</h2><p class="empty-note" id="pushStatus">…</p></section>
    <section class="card"><h2>Search all offers</h2>
      <label class="field"><input id="offerSearch" type="search" aria-label="Search all offers" placeholder="Search Lidl, Mercator, Hofer and Tuš" value="${esc(ui.query)}"></label>
      <div class="chips shop-chips" role="group" aria-label="Shop">
        <button type="button" class="chip${ui.shop ? '' : ' on'}" data-offshop="" aria-pressed="${!ui.shop}">All shops</button>
        ${SHOPS.map((s) => `<button type="button" class="chip${ui.shop === s ? ' on' : ''}" data-offshop="${s}" aria-pressed="${ui.shop === s}">${esc(shopName(s))}</button>`).join('')}
      </div>
      ${browse ? (browse.length ? `<ul class="tx-list">${browse.map(offerRow).join('')}</ul>${q.length >= 2 ? `<button class="secondary" id="watchThis">Watch "${esc(q)}"</button>` : ''}` : `<p class="empty-note">No offers for "${esc(q)}" right now.</p><button class="secondary" id="watchThis">Watch "${esc(q)}"</button>`) : ''}
      <p class="note">${sales.offers ? `${sales.offers.length} offers from Lidl, Mercator, Hofer and Tuš${sales.updatedAt ? `, updated ${esc(new Date(sales.updatedAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}` : ''}. ` : ''}Updated every morning from the shops' websites. Check the price in the shop: offers can end early or differ by store.</p>
    </section>`;

  // The screen redraws when offers arrive; keep what is being typed, and the cursor, when it does.
  const input = view.querySelector('#watchInput');
  if (ui.typing) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  input.addEventListener('input', () => { ui.draft = input.value; });
  input.addEventListener('focus', () => { ui.typing = true; });
  input.addEventListener('blur', () => { setTimeout(() => { if (!view.contains(document.activeElement) || document.activeElement !== view.querySelector('#watchInput')) ui.typing = false; }, 0); });
  view.querySelector('#watchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const w = sales.add(input.value);
    if (!w) { toast('Type what to watch'); return; }
    ui.draft = '';
    input.value = '';
    toast(`Watching "${w.query}"`);
  });
  const listInput = view.querySelector('#listInput');
  if (ui.listTyping) { listInput.focus(); listInput.setSelectionRange(listInput.value.length, listInput.value.length); }
  listInput.addEventListener('input', () => { ui.listDraft = listInput.value; });
  listInput.addEventListener('focus', () => { ui.listTyping = true; });
  listInput.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== view.querySelector('#listInput')) ui.listTyping = false; }, 0); });
  view.querySelector('#listForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const it = list.add(listInput.value);
    if (!it) { toast('Type what to buy'); return; }
    ui.listDraft = '';
    listInput.value = '';
    // Right away: is it on sale somewhere? (Offers load once, then are kept for 30 minutes.)
    if (!sales.offers) await sales.loadOffers();
    const offers = list.offersFor(it);
    if (offers.length) {
      const b = offers[0];
      toast(`On sale: ${it.name} ${money(b.price)}${b.pct ? ` (−${b.pct}%)` : ''} at ${shopName(b.store)}`);
    } else toast(sales.offers ? `Added "${it.name}". Not on sale right now: you'll be told when it is.` : `Added "${it.name}"`);
  });
  view.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', () => list.toggle(b.dataset.done)));
  view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const it = list.all.find((x) => x.id === b.dataset.del);
    list.remove(b.dataset.del);
    if (it) toast(`Removed "${it.name}"`);
  }));
  view.querySelectorAll('[data-sale]').forEach((b) => b.addEventListener('click', () => { ui.sale = ui.sale === b.dataset.sale ? null : b.dataset.sale; rerender(); }));
  view.querySelector('#listClear')?.addEventListener('click', () => { list.clearBought(); toast('Cleared the bought items'); });
  view.querySelectorAll('[data-watch]').forEach((b) => b.addEventListener('click', () => openWatchSheet(sales.all.find((w) => w.id === b.dataset.watch))));
  view.querySelectorAll('[data-more]').forEach((b) => b.addEventListener('click', () => { ui.open = b.dataset.more; rerender(); }));
  view.querySelector('#salesRetry')?.addEventListener('click', () => sales.loadOffers({ force: true }));
  const search = view.querySelector('#offerSearch');
  search.addEventListener('input', () => {
    ui.query = search.value;
    rerender();
    const s2 = view.querySelector('#offerSearch'); s2.focus(); s2.setSelectionRange(s2.value.length, s2.value.length);
  });
  view.querySelectorAll('[data-offshop]').forEach((b) => b.addEventListener('click', () => { ui.shop = b.dataset.offshop || null; rerender(); }));
  view.querySelector('#watchThis')?.addEventListener('click', () => {
    const w = sales.add(q, ui.shop ? [ui.shop] : []);
    if (w) { toast(`Watching "${w.query}"`); ui.query = ''; rerender(); window.scrollTo(0, 0); }
  });
  paintPush();

  async function paintPush() {
    const el = view.querySelector('#pushStatus');
    const card = view.querySelector('#pushCard');
    if (!el) return;
    const st = await sales.pushState().catch(() => 'unsupported');
    if (!view.contains(el)) return;
    const msg = {
      'home-screen': 'To get notifications on iPhone, open Budget from the Home Screen (Share › Add to Home Screen), then turn them on here.',
      unsupported: 'This browser can\'t show notifications. The list above still shows what\'s on sale.',
      denied: 'Notifications are blocked for Budget. Allow them in the phone settings (Settings › Notifications › Budget).',
      on: 'On. You get a notification in the morning when something on your shopping list or watch list goes on sale.',
      off: 'Get a notification in the morning when something on your shopping list or watch list goes on sale.',
    }[st];
    el.textContent = msg;
    card.querySelectorAll('button').forEach((b) => b.remove());
    if (st === 'off' || st === 'on') {
      const b = document.createElement('button');
      b.className = st === 'off' ? 'primary' : 'secondary';
      b.id = st === 'off' ? 'pushOn' : 'pushOff';
      b.textContent = st === 'off' ? 'Turn on notifications' : 'Turn off notifications';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          if (st === 'off') { await sales.enablePush(); toast('Notifications are on'); } else { await sales.disablePush(); toast('Notifications are off'); }
        } catch (e) { toast(e.message || String(e)); }
        paintPush();
      });
      card.appendChild(b);
    }
  }

  function openWatchSheet(w) {
    if (!w) return;
    let stores = [...(w.stores || [])];
    openSheet(`
      <div class="sheet-head"><button class="link-btn" data-close>Cancel</button><h3>Watch</h3><button class="link-btn" id="saveWatch">Save</button></div>
      <label class="field"><span>What to watch</span><input id="wq" maxlength="80" value="${esc(w.query)}"></label>
      <div class="field"><span>Shops (none picked = all shops)</span><div class="chips" id="wshops">
        ${SHOPS.map((s) => `<button type="button" class="chip" data-wshop="${s}">${esc(shopName(s))}</button>`).join('')}
      </div></div>
      <label class="field"><span>Only when the price is at most (leave empty for any price)</span><input id="wmax" inputmode="decimal" value="${w.maxPrice ? (w.maxPrice / 100).toString() : ''}" placeholder="€"></label>
      <button class="primary" id="saveWatch2">Save</button>
      <button class="secondary danger" id="delWatch">Stop watching</button>`, (root) => {
      const paint = () => root.querySelectorAll('[data-wshop]').forEach((b) => { const on = stores.includes(b.dataset.wshop); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      root.querySelectorAll('[data-wshop]').forEach((b) => b.addEventListener('click', () => {
        stores = stores.includes(b.dataset.wshop) ? stores.filter((s) => s !== b.dataset.wshop) : [...stores, b.dataset.wshop];
        paint();
      }));
      paint();
      const save = () => {
        const query = root.querySelector('#wq').value;
        if (!normalize(query)) { toast('Type what to watch'); return; }
        const raw = root.querySelector('#wmax').value.trim().replace(',', '.');
        const max = raw ? Math.round(Number(raw) * 100) : null;
        if (raw && (!Number.isFinite(max) || max <= 0 || max >= 100000000)) { toast('The price must be a number'); return; }
        sales.update(w.id, { query, stores: SHOPS.filter((s) => stores.includes(s)), maxPrice: max });
        document.querySelector('#sheet').close();
      };
      root.querySelector('#saveWatch').addEventListener('click', save);
      root.querySelector('#saveWatch2').addEventListener('click', save);
      root.querySelector('#delWatch').addEventListener('click', () => { sales.remove(w.id); document.querySelector('#sheet').close(); toast(`Stopped watching "${w.query}"`); });
    });
  }
}
