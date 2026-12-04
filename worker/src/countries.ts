// Europe = ISO list including UK/CH/NO/IS/etc., excluding TR/IL/RU (DESIGN.md §3).
const EUROPE = new Set([
  "AL", "AD", "AT", "BY", "BE", "BA", "BG", "HR", "CY", "CZ", "DK", "EE", "FO",
  "FI", "FR", "DE", "GI", "GR", "GG", "HU", "IS", "IE", "IM", "IT", "JE", "LV",
  "LI", "LT", "LU", "MT", "MD", "MC", "ME", "NL", "MK", "NO", "PL", "PT", "RO",
  "SM", "RS", "SK", "SI", "ES", "SJ", "SE", "CH", "UA", "GB", "VA", "XK",
]);

const TIER_A = new Set(["PT", "remote-eu"]);
const TIER_B = new Set(["IE", "GB", "NL"]);

// English + common native spellings seen on job boards.
const NAMES: Record<string, string> = {
  portugal: "PT", "português": "PT", portugues: "PT",
  ireland: "IE", eire: "IE",
  "united kingdom": "GB", uk: "GB", "great britain": "GB", england: "GB",
  scotland: "GB", wales: "GB", "northern ireland": "GB",
  netherlands: "NL", holland: "NL", nederland: "NL",
  germany: "DE", deutschland: "DE",
  france: "FR", españa: "ES", spain: "ES",
  italy: "IT", italia: "IT",
  belgium: "BE", belgique: "BE", belgien: "BE",
  austria: "AT", österreich: "AT", osterreich: "AT",
  switzerland: "CH", schweiz: "CH", suisse: "CH",
  sweden: "SE", sverige: "SE",
  norway: "NO", norge: "NO",
  denmark: "DK", danmark: "DK",
  finland: "FI", suomi: "FI",
  iceland: "IS",
  poland: "PL", polska: "PL",
  czechia: "CZ", "czech republic": "CZ", "czechia (czech republic)": "CZ",
  slovakia: "SK", hungary: "HU", romania: "RO", bulgaria: "BG",
  greece: "GR", croatia: "HR", slovenia: "SI", serbia: "RS",
  estonia: "EE", latvia: "LV", lithuania: "LT",
  luxembourg: "LU", malta: "MT", cyprus: "CY",
  ukraine: "UA", belarus: "BY", moldova: "MD",
  monaco: "MC", "san marino": "SM", "vatican city": "VA",
  andorra: "AD", albania: "AL", "bosnia and herzegovina": "BA",
  montenegro: "ME", "north macedonia": "MK", macedonia: "MK",
  kosovo: "XK", "faroe islands": "FO", svalbard: "SJ", gibraltar: "GI",
  "isle of man": "IM", jersey: "JE", guernsey: "GG", liechtenstein: "LI",
};

export interface Geo {
  country: string | null;
  remote: boolean;
}

// Ashby (and some others) emit bare cities with no country. European cities
// we target (aim-high list: PT first, then Dublin/London/Amsterdam, quant hubs).
const CITIES: Record<string, string> = {
  lisbon: "PT", lisboa: "PT", porto: "PT", oporto: "PT", braga: "PT", coimbra: "PT",
  dublin: "IE", cork: "IE",
  london: "GB", bristol: "GB", edinburgh: "GB", manchester: "GB", cambridge: "GB", oxford: "GB",
  reading: "GB", birmingham: "GB", leeds: "GB", cardiff: "GB", newcastle: "GB", glasgow: "GB",
  brighton: "GB", bath: "GB", southam: "GB",
  amsterdam: "NL", rotterdam: "NL", "the hague": "NL", utrecht: "NL", eindhoven: "NL",
  paris: "FR", lyon: "FR", toulouse: "FR", nice: "FR", bordeaux: "FR", nantes: "FR",
  berlin: "DE", munich: "DE", munchen: "DE", hamburg: "DE", frankfurt: "DE", cologne: "DE",
  koln: "DE", stuttgart: "DE", dusseldorf: "DE", düsseldorf: "DE", karlsruhe: "DE", aachen: "DE",
  madrid: "ES", barcelona: "ES", valencia: "ES", sevilla: "ES", malaga: "ES", bilbao: "ES",
  milan: "IT", milano: "IT", rome: "IT", roma: "IT", turin: "IT", torino: "IT", bologna: "IT",
  zurich: "CH", zürich: "CH", geneva: "CH", genève: "CH", lausanne: "CH", basel: "CH", zug: "CH",
  vienna: "AT", wien: "AT", stockholm: "SE", gothenburg: "SE", göteborg: "SE", malmo: "SE", malmö: "SE",
  oslo: "NO", copenhagen: "DK", kobenhavn: "DK", københavn: "DK", helsinki: "FI", espoo: "FI",
  warsaw: "PL", krakow: "PL", kraków: "PL", wroclaw: "PL", gdansk: "PL", poznan: "PL",
  prague: "CZ", praha: "CZ", brno: "CZ", bratislava: "SK", budapest: "HU", bucharest: "RO",
  sofia: "BG", belgrade: "RS", zagreb: "HR", ljubljana: "SI", tallinn: "EE", riga: "LV",
  vilnius: "LT", luxembourg: "LU", brussels: "BE", antwerp: "BE", gent: "BE",
};

// Non-European country names. Matching one of these (or a US state / Canadian
// province / Australian state) means the location is definitely outside
// Europe, even if a European-sounding city ("London, Ontario") or name
// ("Jersey City, New Jersey") also appears.
const NON_EU_NAMES = [
  "united states", "united states of america", "usa", "u.s.a", "america",
  "canada", "mexico", "brazil", "argentina", "chile", "colombia", "peru",
  "australia", "new zealand", "japan", "china", "hong kong", "taiwan",
  "south korea", "korea", "singapore", "india", "pakistan", "bangladesh",
  "indonesia", "malaysia", "philippines", "vietnam", "thailand",
  "israel", "turkey", "türkiye", "turkiye", "russia", "russian federation",
  "georgia", "armenia", "azerbaijan", "kazakhstan",
  "united arab emirates", "uae", "saudi arabia", "qatar", "egypt", "morocco",
  "south africa", "nigeria", "kenya",
  // Regions whose names contain European names.
  "new england", "new south wales", "nova scotia",
];

const US_STATES: Record<string, string> = {
  al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california",
  co: "colorado", ct: "connecticut", de: "delaware", fl: "florida", ga: "georgia",
  hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa",
  ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland",
  ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi",
  mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada", nh: "new hampshire",
  nj: "new jersey", nm: "new mexico", ny: "new york", nc: "north carolina",
  nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania",
  ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee",
  tx: "texas", ut: "utah", vt: "vermont", va: "virginia", wa: "washington",
  wv: "west virginia", wi: "wisconsin", wy: "wyoming", dc: "district of columbia",
};

const CA_PROVINCES: Record<string, string> = {
  ab: "alberta", bc: "british columbia", mb: "manitoba", nb: "new brunswick",
  nl: "newfoundland", ns: "nova scotia", nt: "northwest territories", nu: "nunavut",
  on: "ontario", pe: "prince edward island", qc: "quebec", sk: "saskatchewan",
  yt: "yukon",
};

const AU_STATES = ["queensland", "western australia", "south australia", "tasmania"];

// Whole-part ISO-3 codes (plus Australian state abbreviations).
const ISO3: Record<string, string> = {
  prt: "PT", irl: "IE", gbr: "GB", nld: "NL", deu: "DE", fra: "FR", esp: "ES",
  ita: "IT", bel: "BE", aut: "AT", che: "CH", swe: "SE", nor: "NO", dnk: "DK",
  fin: "FI", isl: "IS", pol: "PL", cze: "CZ", svk: "SK", hun: "HU", rou: "RO",
  bgr: "BG", grc: "GR", hrv: "HR", svn: "SI", srb: "RS", est: "EE", lva: "LV",
  ltu: "LT", lux: "LU", mlt: "MT", cyp: "CY", ukr: "UA", blr: "BY", mda: "MD",
  alb: "AL", bih: "BA", mne: "ME", mkd: "MK",
};
const NON_EU_ISO3 = new Set([
  "usa", "can", "aus", "nzl", "ind", "jpn", "chn", "sgp", "bra", "mex", "isr",
  "tur", "rus", "zaf", "are", "kor", "hkg", "twn", "arg",
  "nsw", "qld", "vic", "tas", "act",
]);

const NON_EU = "!non-eu"; // sentinel: location is definitely outside Europe

// Lowercase + strip diacritics so "München"/"munchen", "Zürich"/"zurich" match.
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface Matcher { re: RegExp; len: number; code: string }

// Word-boundary (Unicode-aware) matchers, longest names first so that
// "northern ireland" beats "ireland" and "new south wales" beats "wales".
function buildMatchers(entries: [string, string][]): Matcher[] {
  const seen = new Map<string, string>();
  for (const [name, code] of entries) {
    const key = fold(name);
    if (!seen.has(key)) seen.set(key, code);
  }
  return [...seen.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([name, code]) => ({
      re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, "gu"),
      len: name.length,
      code,
    }));
}

const COUNTRY_MATCHERS = buildMatchers([
  ...Object.entries(NAMES),
  ...NON_EU_NAMES.map((n): [string, string] => [n, NON_EU]),
  ...Object.values(US_STATES).map((n): [string, string] => [n, NON_EU]),
  ...Object.values(CA_PROVINCES).map((n): [string, string] => [n, NON_EU]),
  ...AU_STATES.map((n): [string, string] => [n, NON_EU]),
]);
const CITY_MATCHERS = buildMatchers(Object.entries(CITIES));

// All non-overlapping matches in `text` (longest names claim spans first).
function findMatches(text: string, matchers: Matcher[]): { index: number; code: string }[] {
  const taken: [number, number][] = [];
  const hits: { index: number; code: string }[] = [];
  for (const m of matchers) {
    for (const r of text.matchAll(m.re)) {
      const a = r.index ?? 0;
      const b = a + m.len;
      if (taken.some(([x, y]) => a < y && b > x)) continue;
      taken.push([a, b]);
      hits.push({ index: a, code: m.code });
    }
  }
  return hits;
}

// Country signal of one comma-separated part: EU ISO-2 code, NON_EU, an
// "ambiguous:XX" marker (EU code that is also a US state / CA province code,
// e.g. "DE" Germany/Delaware, "NL" Netherlands/Newfoundland), or null.
function partSignal(part: string): string | null {
  const bare = part.replace(/[.()[\]]/g, "").trim();
  if (/^[a-z]{2}$/.test(bare)) {
    if (bare === "uk") return "GB";
    if (bare === "eu") return null; // not a country; remote-EU handled upstream
    const upper = bare.toUpperCase();
    const northAmerican = bare in US_STATES || bare in CA_PROVINCES;
    if (EUROPE.has(upper)) return northAmerican ? `ambiguous:${upper}` : upper;
    return NON_EU; // US state, CA province ("CA" too) or non-European ISO-2
  }
  if (/^[a-z]{3}$/.test(bare)) {
    if (bare in ISO3) return ISO3[bare];
    if (NON_EU_ISO3.has(bare)) return NON_EU;
  }
  const hits = findMatches(part, COUNTRY_MATCHERS);
  if (hits.length === 0) return null;
  // Country usually trails ("Jersey City New Jersey"): rightmost wins.
  return hits.reduce((a, b) => (b.index > a.index ? b : a)).code;
}

function cityIn(parts: string[]): string | null {
  for (const part of parts) {
    const hits = findMatches(part, CITY_MATCHERS);
    if (hits.length > 0) return hits.reduce((a, b) => (b.index < a.index ? b : a)).code;
  }
  return null;
}

// Returns an ISO-2 code, NON_EU, or null (unknown).
function resolveSegment(text: string): string | null {
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  // The most specific country indicator is the last one ("City, Region, Country").
  for (let i = parts.length - 1; i >= 0; i--) {
    const sig = partSignal(parts[i]);
    if (sig === null) continue;
    if (sig.startsWith("ambiguous:")) {
      const code = sig.slice("ambiguous:".length);
      return cityIn(parts.slice(0, i)) === code ? code : NON_EU;
    }
    return sig;
  }
  // No country named at all: fall back to a bare European city.
  return cityIn(parts);
}

export function resolveLocation(locationText: string): Geo {
  const text = fold(locationText);
  const remoteEu = /remote.*(europe|emea)|\beurope\b.*remote|anywhere in europe/.test(text);
  if (remoteEu) return { country: "remote-eu", remote: true };
  // Multi-location texts are ";"-joined (Ashby secondaries). First European
  // segment wins; the per-location expansion rule lands with Step 3 filters.
  for (const segment of text.split(";")) {
    const hit = resolveSegment(segment.trim());
    if (hit && hit !== NON_EU) return { country: hit, remote: false };
  }
  return { country: null, remote: false };
}

export function tierFor(country: string | null): "A" | "B" | "C" | null {
  if (country === null) return null;
  if (TIER_A.has(country)) return "A";
  if (TIER_B.has(country)) return "B";
  if (EUROPE.has(country)) return "C";
  return null;
}
