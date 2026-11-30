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
  sofia: "BG", belgrade: "BG", zagreb: "HR", ljubljana: "SI", tallinn: "EE", riga: "LV",
  vilnius: "LT", luxembourg: "LU", brussels: "BE", antwerp: "BE", gent: "BE",
};

function resolveSegment(text: string): string | null {
  for (const [name, code] of Object.entries(NAMES)) {
    if (text.includes(name)) return code;
  }
  for (const [city, code] of Object.entries(CITIES)) {
    if (new RegExp(`\\b${city.replace(/[^a-z]/g, "")}\\b`).test(text)) return code;
  }
  return null;
}

export function resolveLocation(locationText: string): Geo {
  const text = locationText.toLowerCase();
  const remoteEu = /remote.*(europe|emea)|\beurope\b.*remote|anywhere in europe/.test(text);
  if (remoteEu) return { country: "remote-eu", remote: true };
  // Multi-location texts are ";"-joined (Ashby secondaries). First European
  // segment wins; the per-location expansion rule lands with Step 3 filters.
  for (const segment of text.split(";")) {
    const hit = resolveSegment(segment.trim());
    if (hit) return { country: hit, remote: false };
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
