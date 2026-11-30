// Which sale items match what a person watches ("kafa barcaffe", "pelene", "jogurt"). Shared by the
// daily sales job (to send alerts) and the web app (to list matches). The Flutter app has a copy
// in mobile/lib/core/sales.dart, and both are checked against sales/fixtures/match-cases.json.
//
// Rules:
// - Case, accents and punctuation are ignored: "Čokolada" = "cokolada".
// - Every word of the watch must be found in the item's name or brand. A word matches the start of
//   an item word, so "jogurt" finds "jogurti" and "kav" finds "kava" and "kavo".
// - Longer words also match without their last letter, so Slovenian endings don't get in the way:
//   "jajca" finds "jajce", "banana" finds "banane".
// - Bosnian, Croatian and Serbian words for common groceries also find the Slovenian word that the
//   shops use: "kafa" finds "kava", "pelene" finds "plenice", "mlijeko" finds "mleko".

export function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd')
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
  piletin: ['piscan', 'pisc'], pilec: ['piscan'], pile: ['piscan', 'pisc'], pilic: ['piscan'],
  svinjetin: ['svinjsk', 'svinj'], govedin: ['govej', 'govedin'], teletin: ['telecj', 'telet'],
  ulje: ['olje'], secer: ['sladkor'], brasno: ['moka', 'moko'],
  maslac: ['maslo'], puter: ['maslo'], pavlak: ['smetan'], vrhnj: ['smetan'],
  pirinac: ['riz'], riza: ['riz'], tjestenin: ['testenin'], testenin: ['testenin'],
  krompir: ['krompir'], krumpir: ['krompir'], luk: ['cebul'], paradajz: ['paradiznik'], rajcic: ['paradiznik'],
  jabuk: ['jabolk'], kruska: ['hrusk'], kruske: ['hrusk'], grozd: ['grozdj'], limun: ['limon'],
  sapun: ['milo'], deterdzent: ['detergent', 'pralni'], omeksivac: ['mehcalec'],
  sampon: ['sampon'], pasta: ['pasta'], cetkic: ['scetk', 'zobn'],
  toalet: ['toaletn'], salvet: ['servet', 'prtick'], maramic: ['robck', 'robc'],
  sok: ['sok'], voda: ['voda', 'vod'], pivo: ['pivo', 'piv'], vino: ['vino', 'vin'],
  sir: ['sir'], jogurt: ['jogurt'], cokolad: ['cokolad'], keks: ['keks', 'piskot'],
  kobasic: ['klobas'], kobasica: ['klobas'], salam: ['salam'], sunka: ['sunk'], pecenica: ['hrenovk'],
  riba: ['rib'], tuna: ['tun'], tunjevin: ['tun'],
};

// The stems one typed word stands for. Exported for the tests.
export function wordStems(word) {
  const w = normalize(word).replace(/\s+/g, '');
  if (!w) return [];
  const stems = new Set([w]);
  if (w.length >= 5 && /[aeiou]$/.test(w)) stems.add(w.slice(0, -1));
  for (const [typed, shop] of Object.entries(SYNONYMS)) {
    if (w === typed || (typed.length >= 4 && w.startsWith(typed)) || [...stems].includes(typed)) shop.forEach((s) => stems.add(s));
  }
  return [...stems];
}

function itemWords(item) {
  return normalize(`${item.name || ''} ${item.brand || ''}`).split(' ').filter(Boolean);
}

// True when every word of the watch is found in the item.
export function matches(query, item) {
  const typed = normalize(query).split(' ').filter(Boolean);
  if (!typed.length) return false;
  const words = itemWords(item);
  return typed.every((t) => {
    const stems = wordStems(t);
    // Numbers and very short words must match a whole word ("5" in "pelene 5" is not "500 g").
    if (/^\d+$/.test(t) || t.length <= 2) return words.includes(t) || stems.some((s) => s !== t && words.some((w) => w.startsWith(s)));
    return stems.some((s) => words.some((w) => w.startsWith(s)));
  });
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
