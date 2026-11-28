// Temporary probe: which store pages answer from GitHub's machines, and what they contain.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const urls = (process.env.URLS || '').split(/\s+/).filter(Boolean);
for (const raw of urls) {
  const [u, snip] = raw.split('|');
  try {
    const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'sl-SI,sl;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(25000) });
    const t = await r.text();
    console.log(`\n=== ${u}\n-> ${r.status} ${r.url} ${r.headers.get('content-type')} ${t.length}B`);
    if (/robots\.txt$/.test(u)) { console.log(t.slice(0, 3000)); continue; }
    if (snip) { let i = t.indexOf(snip); console.log(i < 0 ? 'snip not found; head: ' + t.slice(0, 1500) : 'snip: ' + t.slice(Math.max(0, i - 200), i + 3500)); continue; }
    if (/json|xml/.test(r.headers.get('content-type') || '')) { console.log(t.slice(0, 2500)); continue; }
    const links = [...new Set([...t.matchAll(/(?:href|src|action)=["']([^"']+)["']/g)].map(m => m[1]).filter(h => /akcij|ponudb|letak|katalog|api|json|graphql|offer|promo|znizan|flyer|leaflet|publitas|issuu/i.test(h)))];
    console.log('links:', links.slice(0, 60).join('\n  '));
    const apis = [...new Set([...t.matchAll(/https?:\\?\/\\?\/[^"'\s<>]*(?:api|graphql|json|publitas|leaflet)[^"'\s<>]*/gi)].map(m => m[0]))];
    console.log('api-ish:', apis.slice(0, 40).join('\n  '));
  } catch (e) { console.log(`\n=== ${u}\n-> ERROR ${e.message}`); }
}
