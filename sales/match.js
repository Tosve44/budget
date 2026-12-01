// Which sale items match what a person watches ("kafa barcaffe", "pelene", "jogurt"). Shared by the
// daily sales job (to send alerts) and the web app (watch list, shopping list, search). The Flutter
// app has a copy in mobile/lib/core/sales.dart, and both are checked against
// sales/fixtures/match-cases.json.
//
// The watched word must be the product itself, not something that merely contains it: "jajca" finds
// "Jajca hlevske reje", but not "Jajčni rezanci", "Čokoladna jajčka" or "Rezanci z jajci".
//
// Rules:
// - Case, accents and punctuation are ignored: "Čokolada" = "cokolada".
// - Every typed word must be a whole word of the item's name or brand. Only grammatical endings may
//   differ ("jogurt" finds "jogurti", "jajca" finds "jajce", "banana" finds "banane"), so longer
//   words built on it don't count ("jajca" is not "jajčni", "kava" is not "kavbojke", "sir" is not
//   "sirup", "mleko" is not "mlekarne").
// - At least one typed word must be the product: in the first part of the name (before the first
//   comma), and not after a word like "z", "s", "za", "in", "v" ("Rezanci z jajci" is noodles), or a
//   brand (the brand field or, when an offer has none, a capitalised word inside the name).
// - A product word with a candy word in front ("Čokoladno jajce") only counts when that word is
//   typed too ("čokoladna jajca"). Food words in body care ("Mleko za telo") don't count either.
// - Brands forgive one typo in long words (7+ letters): "barcafe" finds "Barcaffe".
// - Numbers and very short words must match a whole word ("5" in "pelene 5" is not "500 g").
// - Bosnian, Croatian and Serbian words for common groceries also find the Slovenian word that the
//   shops use: "kafa" finds "kava", "pelene" finds "plenice", "mlijeko" finds "mleko".

export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Word stems a person might type (left) and the Slovenian stems that shops print (right).
// Both sides are already normalized (no accents). A typed word also always matches itself.
export const SYNONYMS = {
  kafa: ['kav'], kafe: ['kav'], kava: ['kav'],
  mlijeko: ['mlek'], mleko: ['mlek'], mlijecn: ['mlecn'],
  hljeb: ['kruh'], hleb: ['kruh'], hlijeb: ['kruh'],
  jaja: ['jajc', 'jajca'], jaje: ['jajc', 'jajce'],
  pelene: ['plenic'], pelena: ['plenic'],
  piletin: ['piscan', 'piscanec', 'piscancj'], pilec: ['piscan', 'piscanec'], pile: ['piscan', 'piscanec', 'piscancj'], pilic: ['piscan', 'piscanec'],
  svinjetin: ['svinjsk', 'svinjin'], govedin: ['govej', 'govedin'], teletin: ['telecj', 'teletin'],
  ulje: ['olje'], secer: ['sladkor'], brasno: ['moka', 'moko'],
  maslac: ['maslo'], puter: ['maslo'], pavlak: ['smetan'], vrhnj: ['smetan'],
  pirinac: ['riz'], riza: ['riz'], tjestenin: ['testenin'], testenin: ['testenin'],
  krompir: ['krompir'], krumpir: ['krompir'], luk: ['cebul'], paradajz: ['paradiznik'], rajcic: ['paradiznik'],
  jabuk: ['jabolk'], kruska: ['hrusk'], kruske: ['hrusk'], grozd: ['grozdj'], limun: ['limon'],
  sapun: ['milo'], deterdzent: ['detergent', 'pralni'], omeksivac: ['mehcalec'],
  sampon: ['sampon'], pasta: ['pasta'], cetkic: ['scetk', 'zobn'],
  toalet: ['toaletn'], salvet: ['servet', 'prtick'], maramic: ['robck', 'robcek'],
  sok: ['sok'], voda: ['voda', 'vod'], pivo: ['pivo', 'piv'], vino: ['vino', 'vin'],
  sir: ['sir'], jogurt: ['jogurt'], cokolad: ['cokolad'], keks: ['keks', 'piskot'],
  kobasic: ['klobas'], kobasica: ['klobas'], salam: ['salam'], sunka: ['sunk'], pecenica: ['hrenovk'],
  riba: ['rib'], tuna: ['tun', 'tunin'], tunjevin: ['tun', 'tunin'],
};

// The stems one typed word stands for. Exported for the tests.
export function wordStems(word) {
  const w = normalize(word).replace(/\s+/g, '');
  if (!w) return [];
  const stems = new Set([w]);
  if (w.length >= 5 && /[aeiou]$/.test(w)) stems.add(w.slice(0, -1));
  synonymStems(w).forEach((s) => stems.add(s));
  return [...stems];
}

// The Slovenian stems a typed (normalized) word stands for.
function synonymStems(w) {
  const own = w.length >= 5 && /[aeiou]$/.test(w) ? [w, w.slice(0, -1)] : [w];
  const out = new Set();
  for (const [typed, shop] of Object.entries(SYNONYMS)) {
    if (w === typed || (typed.length >= 4 && w.startsWith(typed)) || own.includes(typed)) shop.forEach((s) => out.add(s));
  }
  return [...out];
}

// Endings that only change the grammar of a word (jajce, jajca, jajc, jajci, jajcem, ...). Anything
// longer makes another word (jajčni, kavbojke, sirup), which doesn't count.
const ENDINGS = new Set(['', 'a', 'e', 'i', 'o', 'u', 'om', 'em', 'ih', 'ah', 'am', 'mi', 'ami', 'ama']);
// After these words the name describes something else: "Rezanci z jajci", "Milo, mleko in med".
const LINKS = new Set(['z', 's', 'za', 'v', 'iz', 'na', 'in', 'ali', 'brez', 'ob', 'pri', 'po', 'od', 'do', 'k', 'h', 'ter', 'with', 'und', 'mit']);
// Candy words that turn a product into a sweet: "Čokoladno jajce", "Marcipanov krompir".
const CANDY = ['cokoladn', 'kakavov', 'kakavn', 'marcipan', 'sladkorn', 'zelatinast', 'zelejn'];
// Body care: "Mleko za telo", "Olje za lase". Food words there are not the food.
const CARE = /\bza (telo|obraz|roke|noge|lase|lasje|prhanje|tusiranje|kopel|soncenje|po soncenju|britje|po britju|nego|ustnice|ciscenje|odstranjevanje|otroke in odrasle)\b/;
const FOOD = ['mlek', 'olj', 'masl', 'med', 'jogurt', 'kav', 'cokolad', 'kokos', 'mandelj', 'smetan', 'sir', 'maslin', 'riz', 'ovs', 'jajc', 'limon', 'jabolk'];

const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

// The item's words, each with where it stands: in the product part of the name (head), a brand,
// or elsewhere.
function itemWords(item) {
  const out = [];
  // Without a brand field (Tuš), capitalised words inside the name are the brand ("Sir Jošt President").
  const noBrand = !normalize(item.brand);
  String(item.name || '').split(',').forEach((part, pi) => {
    let head = pi === 0;
    plain(part).split(/[^A-Za-z0-9]+/).filter(Boolean).forEach((raw, i) => {
      const w = raw.toLowerCase();
      if (LINKS.has(w)) head = false;
      const brand = noBrand && /^[A-Z]/.test(raw) && !(pi === 0 && i === 0) && !/^\d/.test(raw) && w.length > 1;
      out.push({ w, head, brand });
    });
  });
  normalize(item.brand).split(' ').filter(Boolean).forEach((w) => out.push({ w, head: false, brand: true }));
  return out;
}

// Levenshtein distance is at most one.
function oneTypo(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

const isShort = (t) => /^\d+$/.test(t) || t.length <= 2;

// Does typed word t (with its stems) match item word w?
// A stem made by dropping the typed word's last vowel ("milka" -> "milk") needs an ending back, so
// "milka" finds "Milke" but not "Milk".
function wordMatch(t, stems, w) {
  if (isShort(t)) return w === t || stems.some((s) => s !== t && w.startsWith(s) && ENDINGS.has(w.slice(s.length)));
  const cut = t.length >= 5 && /[aeiou]$/.test(t) && !synonymStems(t).includes(t.slice(0, -1)) ? t.slice(0, -1) : null;
  return stems.some((s) => w.startsWith(s) && ENDINGS.has(w.slice(s.length)) && !(s === cut && w === s));
}

// True when the item is what the person typed (see the rules at the top).
export function matches(query, item) {
  const typed = normalize(query).split(' ').filter(Boolean);
  if (!typed.length) return false;
  const words = itemWords(item);
  const typedStems = typed.map(wordStems);
  // Where each typed word is found: indexes of item words.
  const found = typed.map((t, ti) => words.map((x, i) => (wordMatch(t, typedStems[ti], x.w)
    || (x.brand && t.length >= 7 && t[0] === x.w[0] && oneTypo(t, x.w)) ? i : -1)).filter((i) => i >= 0));
  if (found.some((f) => !f.length)) return false;
  const content = typed.map((t, ti) => ti).filter((ti) => !isShort(typed[ti]));
  if (!content.length) return true;
  const covered = (i) => found.some((f) => f.includes(i));
  // Body care, unless that is what was typed ("mleko za telo").
  const careFor = normalize(item.name).match(CARE)?.[1].split(' ');
  const care = careFor && !careFor.some((c) => words.some((x, i) => x.w === c && covered(i)));
  return content.some((ti) => found[ti].some((i) => {
    const x = words[i];
    if (x.brand) return true;
    if (!x.head) return false;
    if (care && FOOD.some((f) => x.w.startsWith(f))) return false;
    // A candy word in front of it must be typed too.
    for (let j = 0; j < i; j++) if (words[j].head && CANDY.some((c) => words[j].w.startsWith(c)) && !covered(j)) return false;
    return true;
  }));
}

// A watch: { id, query, stores?: ["lidl", ...] (empty = all shops), maxPrice?: cents }.
export function watchMatches(watch, item, today = null) {
  if (!watch || !item) return false;
  if (watch.stores?.length && !watch.stores.includes(item.store)) return false;
  if (watch.maxPrice && item.price > watch.maxPrice) return false;
  if (today && item.validTo && item.validTo < today) return false;
  return matches(watch.query, item);
}

// Matches for a list of watches, best deals first. Returns [{ watch, items: [...] }].
export function findMatches(watches, items, today = null) {
  return (watches || []).map((watch) => ({
    watch,
    items: items.filter((it) => watchMatches(watch, it, today))
      .sort((a, b) => (b.pct || 0) - (a.pct || 0) || a.price - b.price || a.name.localeCompare(b.name)),
  }));
}

export const STORE_NAMES = { lidl: 'Lidl', mercator: 'Mercator', hofer: 'Hofer', tus: 'Tuš', spar: 'Spar' };
