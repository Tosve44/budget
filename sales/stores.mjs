// How to read each shop's current offers. Every shop gives a list of the same plain items:
//   { id, store, name, brand, price, oldPrice, pct, validFrom, validTo, size, url, image, note }
// Money is whole cents. Dates are "YYYY-MM-DD" (Slovenian time) or null when the shop doesn't say.
// pct is the discount in percent, or null. note is extra info such as "2+1 gratis" or "Pika kartica".
//
// Each shop has pages(): the web addresses to read, and parse(text, url): the items on one page.
// A shop whose page layout changed gives an empty list rather than wrong prices; the daily job
// then keeps yesterday's items for that shop and says so in its log.

const cents = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/\s|€/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
};
const pctOf = (price, old) => (price && old && old > price ? Math.round((1 - price / old) * 100) : null);
// A Unix time in seconds, as a date in Slovenia.
const sloDate = (sec) => {
  if (!sec) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(sec * 1000));
};
const ymd = (s) => (/^\d{8}/.test(s || '') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const decodeHtml = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const valid = (it) => it.name && it.price > 0 && it.price < 1000000;

// ---------- Lidl: the shop's own search, sorted by discount ----------
export const lidl = {
  name: 'Lidl',
  pageSize: 100,
  url: (offset) => `https://www.lidl.si/q/api/search?assortment=SI&locale=sl_SI&version=v2.0.0&sort=percentageDiscount-desc&fetchsize=100&offset=${offset}`,
  // How many items the search has, to know how many pages to read.
  total: (text) => JSON.parse(text).numFound || 0,
  parse(text) {
    const out = [];
    for (const it of JSON.parse(text).items || []) {
      const g = it?.gridbox?.data;
      if (!g) continue;
      const p = g.price || {};
      const plus = (g.lidlPlus || [])[0]?.price;
      let price = cents(p.price);
      let old = cents(p.discount?.deletedPrice ?? p.oldPrice);
      let note = null;
      // Some offers are only with the Lidl Plus app.
      if (plus?.price && (!price || cents(plus.price) < price)) {
        old = old || price;
        price = cents(plus.price);
        note = 'Lidl Plus';
      }
      const highlight = clean((g.lidlPlus || [])[0]?.highlightText || p.discount?.discountText || '');
      if (highlight && !/^-?\d+\s*%$/.test(highlight)) note = note ? `${note}, ${highlight}` : highlight;
      const validFrom = sloDate(g.storeStartDate);
      const validTo = sloDate(g.storeEndDate);
      // Without a lower price or an offer week, it's an ordinary product, not an offer.
      if (!old && !validFrom) continue;
      const item = {
        id: `lidl:${g.productId || g.erpNumber || g.itemId}`,
        store: 'lidl',
        name: clean(g.keyfacts?.title || g.title || g.fullTitle),
        brand: clean(g.brand?.showBrand === false ? '' : g.brand?.name) || null,
        price, oldPrice: old && old > price ? old : null,
        pct: (note?.startsWith('Lidl Plus') ? null : p.discount?.percentageDiscount) || pctOf(price, old),
        validFrom, validTo,
        size: clean(p.packaging?.text) || null,
        url: g.canonicalUrl ? `https://www.lidl.si${g.canonicalUrl}` : null,
        image: g.image || null,
        note,
      };
      if (valid(item)) out.push(item);
    }
    return out;
  },
};

// ---------- Mercator: the online shop's product list, only discounted products ----------
const MERCATOR_DISCOUNTS = '1,2,3,4,5,6,10,11,15,16,18,100,103,109,113,114,115,126,101,108,110,111,104,105,106,112';
export const mercator = {
  name: 'Mercator',
  pageSize: 100,
  // The shop counts pages, not products: offset 1 is the second page. Its order shifts a little
  // between requests, so a product can show up twice (dedupe() keeps one) or, rarely, be missed for a day.
  url: (page) => `https://mercatoronline.si/products/browseProducts/getProducts?limit=100&offset=${page}&filterData%5Bdiscounts%5D=${encodeURIComponent(MERCATOR_DISCOUNTS)}`,
  total: (text) => JSON.parse(text).products?.[0]?.total || 0,
  parse(text) {
    const out = [];
    for (const p of JSON.parse(text).products || []) {
      const d = p.data;
      if (!d) continue;
      const normal = cents(d.normal_price);
      const current = cents(d.current_price);
      // Labels such as "Izbrana kakovost" have no value; they are not discounts.
      const offers = (d.discounts || []).filter((x) => x.value && Number(x.value) !== 0);
      if (!offers.length && !(current && normal && current < normal)) continue;
      const o = offers[0] || {};
      const text = clean(o.hover_text);
      const lower = cents(o.discount_price) || (current < normal ? current : null);
      let price = lower || normal;
      let note = null;
      if (/pika/i.test(text)) note = 'Pika kartica';
      // "Ob nakupu 2 izdelkov ali več je vsak 25% ceneje": the price only drops when buying several.
      if (!lower && /ob nakupu/i.test(text)) { note = text; price = normal; }
      const pct = lower ? pctOf(lower, normal) : Math.abs(Number(o.value)) || null;
      const item = {
        id: `mercator:${d.cinv || p.itemId}`,
        store: 'mercator',
        name: clean(d.name),
        brand: clean(d.brand_name) || null,
        price,
        oldPrice: lower && normal > lower ? normal : null,
        pct,
        validFrom: ymd(o.valid_from), validTo: ymd(o.valid_to),
        size: null,
        url: p.url ? `https://mercatoronline.si${p.url}` : null,
        image: p.mainImageSrc || null,
        note,
      };
      if (valid(item)) out.push(item);
    }
    return out;
  },
};

// ---------- Hofer: the weekly special offers ("posebna ponudba") ----------
export const hofer = {
  name: 'Hofer',
  pageSize: 60,
  url: (offset) => `https://api.hofer.si/v3/product-search?currency=EUR&serviceType=walk-in&categoryKey=1588161418378530&limit=60&offset=${offset}`,
  total: (text) => JSON.parse(text).meta?.pagination?.totalCount || 0,
  parse(text) {
    const out = [];
    for (const d of JSON.parse(text).data || []) {
      const badges = (d.badges || []).flatMap((b) => b.items || []).map((b) => clean(b.displayText)).filter(Boolean);
      if (badges.some((b) => /to ni akcija/i.test(b))) continue;
      const price = d.price?.amountRelevant || d.price?.amount || null;
      const old = cents((d.price?.wasPriceDisplay || '').replace(/[^\d,.]/g, ''));
      const item = {
        id: `hofer:${d.sku}`,
        store: 'hofer',
        name: clean(d.name),
        brand: clean(d.brandName) || null,
        price,
        oldPrice: old && old > price ? old : null,
        pct: pctOf(price, old),
        // Hofer's specials are on sale from a day on, while stocks last.
        validFrom: /^\d{4}-\d\d-\d\d$/.test(d.onSaleDate || '') ? d.onSaleDate : null,
        validTo: null,
        size: clean(d.sellingSize) || null,
        url: d.urlSlugText ? `https://www.hofer.si/izdelek/${d.urlSlugText}-${d.sku}` : null,
        image: (d.assets?.[0]?.url || '').replace('{width}', '300').replace('{slug}', d.urlSlugText || 'izdelek') || null,
        note: badges.filter((b) => !/^-?\d+\s*%$/.test(b)).join(', ') || null,
      };
      if (valid(item)) out.push(item);
    }
    return out;
  },
};

// ---------- Tuš: the offer pages on tus.si (36 products per page) ----------
const TUS_LISTS = [
  ['aktualno-iz-kataloga', null],
  ['vec-je-ceneje', 'Kupi več, plačaj manj'],
  ['tus-klub-50', 'Tuš klub kartica'],
];
export const tus = {
  name: 'Tuš',
  lists: TUS_LISTS,
  url: (list, page) => `https://www.tus.si/aktualno/akcijska-ponudba/${list}/${page > 1 ? `page/${page}/` : ''}`,
  parse(html, note = null) {
    const out = [];
    const cards = String(html).split('<div class="card card-product').slice(1);
    for (const raw of cards) {
      const card = raw.split('</li>')[0];
      const attr = (name) => decodeHtml((card.match(new RegExp(`data-gtm4wp_${name}="([^"]*)"`)) || [])[1] || '');
      const name = clean(attr('product_name') || decodeHtml((card.match(/<h3>\s*<a[^>]*>([^<]+)<\/a>/) || [])[1]));
      const price = cents((card.match(/<span class="price[^"]*">([^<]+)<\/span>/) || [])[1]);
      const condition = clean(decodeHtml((card.match(/product-card-offer-conditions[^>]*>\s*<label>([^<]+)/) || [])[1]));
      const old = cents((card.match(/Redna cena:\s*([^<]+)</) || [])[1]);
      const ean = (card.match(/data-product-ean="(\d+)"/) || [])[1] || attr('product_sku');
      const pct = Number((card.match(/class="discount[^"]*"[^>]*>\s*<span>(\d+)<\/span>/) || [])[1]) || pctOf(price, old);
      const url = attr('product_url') || null;
      // Every product on these pages is an offer, even when the page shows no regular price.
      const item = {
        id: `tus:${ean || attr('product_id') || name}`,
        store: 'tus',
        name, brand: clean(attr('product_brand')) || null,
        price, oldPrice: old && old > price ? old : null, pct: pct || null,
        validFrom: null, validTo: null, size: null,
        url, image: (card.match(/<noscript><img src="([^"]+)"/) || [])[1] || null,
        note: condition ? condition.replace(/^Akcijska cena velja za kos ob nakupu (\d+) ali več izdelkov\.?$/i, 'Ob nakupu $1 ali več') : note,
      };
      if (valid(item)) out.push(item);
    }
    return out;
  },
};

export const STORES = { lidl, mercator, hofer, tus };
