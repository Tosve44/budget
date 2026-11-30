// Reads every shop's current offers, one page at a time, slowly and politely.
// fetchText(url) is passed in, so the tests can serve saved pages instead of the internet.
import { lidl, mercator, hofer, tus } from './stores.mjs';

const MAX_PAGES = 80; // safety stop, far above what any shop has today
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function paged(store, fetchText, { pageIndex, delay, log }) {
  const items = [];
  const first = await fetchText(store.url(0));
  const total = store.total(first);
  items.push(...store.parse(first));
  const pages = Math.min(MAX_PAGES, Math.ceil(total / store.pageSize));
  for (let i = 1; i < pages; i++) {
    await sleep(delay);
    const page = store.parse(await fetchText(store.url(pageIndex ? i : i * store.pageSize)));
    if (!page.length) break;
    items.push(...page);
  }
  log?.(`${store.name}: ${total} on the shop's list, ${items.length} read`);
  return items;
}

async function tusAll(fetchText, { delay, log }) {
  const items = [];
  for (const [list, note] of tus.lists) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (items.length) await sleep(delay);
      const found = tus.parse(await fetchText(tus.url(list, page)), note);
      if (!found.length) break;
      items.push(...found);
    }
  }
  log?.(`Tuš: ${items.length} read`);
  return items;
}

const READERS = {
  lidl: (f, o) => paged(lidl, f, { ...o, pageIndex: false }),
  mercator: (f, o) => paged(mercator, f, { ...o, pageIndex: true }),
  hofer: (f, o) => paged(hofer, f, { ...o, pageIndex: false }),
  tus: (f, o) => tusAll(f, o),
};

// Same product twice (it is on two Tuš lists, or on two pages while the list changed): keep the cheaper.
export function dedupe(items) {
  const byId = new Map();
  for (const it of items) {
    const had = byId.get(it.id);
    if (!had || it.price < had.price) byId.set(it.id, had && !it.note ? { ...it, note: had.note } : it);
  }
  return [...byId.values()];
}

// Returns { items, failed: ["spar", ...] }. A shop that fails doesn't stop the others.
export async function collectAll(fetchText, { stores = Object.keys(READERS), delay = 1500, log = console.log } = {}) {
  const items = [];
  const failed = [];
  for (const s of stores) {
    try {
      const found = await READERS[s](fetchText, { delay, log });
      if (!found.length) throw new Error('no offers found, the page layout may have changed');
      items.push(...found);
    } catch (e) {
      failed.push(s);
      log?.(`${s}: FAILED: ${e.message}`);
    }
  }
  return { items: dedupe(items), failed };
}
