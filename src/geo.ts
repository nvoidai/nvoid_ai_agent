import { COUNTRIES, REGION_ALIASES, type CountryDef } from "./catalog/countries.js";

export const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

export interface City { id: string; name: string; cc: string; region: string; aliases: string[]; minor: boolean }
export const CITIES: City[] = COUNTRIES.flatMap((c) => c.cities.map((d): City => ({
  id: `${c.code}:${d.name.toLowerCase()}`, name: d.name, cc: c.code, region: `${c.code}:${d.region}`, minor: d.minor,
  aliases: [d.name, ...d.aliases].map(norm),
})));
const citiesOf = new Map<string, City[]>();
for (const c of CITIES) citiesOf.set(c.cc, [...(citiesOf.get(c.cc) ?? []), c]);
const REGION_ALIAS_N = Object.entries(REGION_ALIASES).map(([id, a]) => [id, a.map(norm)] as const);
const COUNTRY_ALIAS_N = COUNTRIES.map((c) => ({ cc: c.code, aliases: [c.name, ...c.aliases, c.code.length > 2 ? c.code : ""].filter(Boolean).map(norm) }));

export const getCountry = (cc: string): CountryDef | undefined => COUNTRIES.find((c) => c.code === cc);
export function resolveCountry(input?: string): CountryDef | undefined {
  if (!input?.trim()) return undefined;
  const n = norm(input);
  return COUNTRIES.find((c) => c.code.toLowerCase() === n.trim() || c.slug === input.trim().toLowerCase() || norm(c.name) === n || c.aliases.some((a) => norm(a) === n));
}

/** Countries mentioned explicitly in a location text ("Berlin, Germany", "Remote - USA"). */
export function countriesIn(text: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  const t = norm(text);
  for (const c of COUNTRY_ALIAS_N) if (c.aliases.some((a) => t.includes(a))) out.add(c.cc);
  return out;
}
export function citiesIn(text: string | undefined, cc?: string): City[] {
  if (!text) return [];
  const t = norm(text);
  const found = (cc ? citiesOf.get(cc) ?? [] : CITIES).filter((c) => c.aliases.some((a) => t.includes(a)));
  for (const [rid, aliases] of REGION_ALIAS_N) if ((!cc || rid.startsWith(cc + ":")) && aliases.some((a) => t.includes(a)))
    CITIES.filter((c) => c.region === rid && !found.includes(c)).forEach((c) => found.push(c));
  return found;
}

export interface WantedPlace { cc?: string; city?: City; regionWide?: string; cityText?: string }
/** Resolve what the user typed as a city, inside a country when one is given. */
export function resolveCity(input: string | undefined, cc?: string): WantedPlace {
  const cityText = input?.trim().slice(0, 80);
  if (!cityText) return { cc };
  const n = norm(cityText);
  for (const [rid, aliases] of REGION_ALIAS_N) if ((!cc || rid.startsWith(cc + ":")) && aliases.some((a) => a === n)) {
    const first = CITIES.find((c) => c.region === rid && !c.minor);
    return { cc: rid.split(":")[0], city: first, regionWide: rid, cityText };
  }
  const pool = cc ? citiesOf.get(cc) ?? [] : CITIES;
  const hit = pool.find((c) => c.aliases.some((a) => a === n)) ?? pool.find((c) => c.aliases.some((a) => n.includes(a) && a.trim().length > 3));
  return hit ? { cc: hit.cc, city: hit, cityText } : { cc, cityText };
}

const REMOTE = /\b(remote|work from home|wfh|anywhere|worldwide|work from anywhere|distributed|flexible)\b/i;
export const isRemoteText = (...parts: (string | undefined)[]) => parts.some((p) => !!p && REMOTE.test(p));

export type GeoLevel = "exact" | "nearby" | "country" | "remote" | "unknown" | "none";
export interface GeoMatch { level: GeoLevel; score: number }
export const GEO_SCORE: Record<GeoLevel, number> = { exact: 1, nearby: 0.75, remote: 0.5, country: 0.4, unknown: 0.2, none: 0 };
const lvl = (level: GeoLevel): GeoMatch => ({ level, score: GEO_SCORE[level] });

export function matchPlace(job: { location?: string; remote: boolean }, want: WantedPlace, includeRemote = true): GeoMatch {
  const loc = job.location ?? "";
  const mentioned = countriesIn(loc);
  if (want.cc && mentioned.size && !mentioned.has(want.cc)) return lvl("none"); // explicitly another country ("Remote - Germany")
  const jobCities = citiesIn(loc, want.cc);
  const inCountry = jobCities.length > 0 || (!!want.cc && mentioned.has(want.cc));

  if (want.city) {
    if (want.regionWide ? jobCities.some((c) => c.region === want.regionWide) : jobCities.some((c) => c.id === want.city!.id)) return lvl("exact");
    if (jobCities.some((c) => c.region === want.city!.region)) return lvl("nearby");
  } else if (want.cityText) {
    if (norm(loc).includes(norm(want.cityText))) return lvl("exact");
  } else if (want.cc && inCountry) return lvl("exact"); // country-only search: any job in the country

  if (includeRemote && (job.remote || isRemoteText(loc))) return lvl("remote");
  if (want.cc && inCountry) return lvl("country");
  if (!loc.trim()) return lvl("unknown");
  return lvl("none");
}

/** Best-effort structured location for the API response. */
export function describeLocation(raw: string | undefined, cc?: string) {
  const text = raw ?? "";
  const mentioned = [...countriesIn(text)];
  const city = citiesIn(text, cc ?? mentioned[0])[0] ?? (cc ? undefined : citiesIn(text)[0]);
  return { raw: text.slice(0, 200), city: city?.name ?? null, countryCode: city?.cc ?? mentioned[0] ?? null };
}

/** Does this location belong to a country we serve (or is it open remote)? Used to keep the in-memory board index lean. */
const FOREIGN = /\b(brazil|mexico|latam|argentina|colombia|japan|korea|china|israel|nigeria|kenya|south africa|thailand|vietnam|indonesia|philippines|spain|italy|portugal|sweden|norway|denmark|finland|ireland|switzerland|austria|czech|romania|hungary)\b/i;
export function servedLocation(location: string | undefined, remote: boolean): boolean {
  if (!location?.trim()) return true;
  if (countriesIn(location).size || citiesIn(location).length) return true;
  return (remote || isRemoteText(location)) && !FOREIGN.test(location);
}
