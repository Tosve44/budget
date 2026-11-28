// Temporary: saves raw store responses into sales/fixtures/raw so the parsers can be written and tested offline.
import { writeFileSync, mkdirSync } from 'node:fs';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const D = 'sales/fixtures/raw'; mkdirSync(D, { recursive: true });
const disc = encodeURIComponent('1,2,3,4,5,6,10,11,15,16,18,100,103,109,113,114,115,126,101,108,110,111,104,105,106,112');
const jobs = {
  'mercator-o1.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=1&filterData%5Bdiscounts%5D=${disc}`,
  'mercator-o40.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=40&filterData%5Bdiscounts%5D=${disc}`,
  'mercator-o60.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=60&filterData%5Bdiscounts%5D=${disc}`,
  'mercator-o105.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=40&offset=105&filterData%5Bdiscounts%5D=${disc}`,
  'mercator-l100.json': `https://mercatoronline.si/products/browseProducts/getProducts?limit=100&offset=0&filterData%5Bdiscounts%5D=${disc}`,
  'tus-katalog-p9.html': 'https://www.tus.si/aktualno/akcijska-ponudba/aktualno-iz-kataloga/page/9/',
  'tus-katalog-p40.html': 'https://www.tus.si/aktualno/akcijska-ponudba/aktualno-iz-kataloga/page/40/',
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
