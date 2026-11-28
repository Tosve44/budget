// Temporary: saves raw store responses into sales/fixtures/raw so the parsers can be written and tested offline.
import { writeFileSync, mkdirSync } from 'node:fs';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const D = 'sales/fixtures/raw'; mkdirSync(D, { recursive: true });
const disc = encodeURIComponent('1,2,3,4,5,6,10,11,15,16,18,100,103,109,113,114,115,126,101,108,110,111,104,105,106,112');
const jobs = {
  'lidl-search.json': 'https://www.lidl.si/q/api/search?assortment=SI&locale=sl_SI&version=v2.0.0&sort=percentageDiscount-desc&fetchsize=48&offset=0',
  'lidl-search-p2.json': 'https://www.lidl.si/q/api/search?assortment=SI&locale=sl_SI&version=v2.0.0&sort=percentageDiscount-desc&fetchsize=48&offset=340',
  'mercator.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=0&filterData%5Bdiscounts%5D=${disc}`,
  'mercator-end.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=2980&filterData%5Bdiscounts%5D=${disc}`,
  'hofer-q.json': 'https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&q=kava&limit=30',
  'hofer-cat-a.json': 'https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&categoryKey=1588161418378530&limit=60&offset=0',
  'hofer-cat-b.json': 'https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&category=1588161418378530&limit=60&offset=0',
  'hofer-cat-c.json': 'https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&categoryId=1588161418378530&limit=60&offset=0',
  'hofer-cat-d.json': 'https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&categoryKey=1588161418378360&limit=60&offset=0',
  'hofer-special.html': 'https://www.hofer.si/posebna-ponudba/2026-11-30',
  'hofer-overview.html': 'https://www.hofer.si/izdelki/pregled-posebne-ponudbe/k/1588161418378530',
  'tus.html': 'https://www.tus.si/aktualno/akcijska-ponudba/',
  'spar-home.html': 'https://online.spar.si/',
  'spar-letak.html': 'https://online.spar.si/category/aktualno/akcije-dom-in-prosti-cas/aktualni-letak/S17/S17-2/S17-2-1',
  'spar-search.html': 'https://online.spar.si/search?name=kava',
};
for (const [f, u] of Object.entries(jobs)) {
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'sl-SI,sl;q=0.9' }, signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    writeFileSync(`${D}/${f}`, t);
    console.log(f, r.status, t.length);
  } catch (e) { console.log(f, 'ERROR', e.message); }
  await new Promise((res) => setTimeout(res, 1500));
}
