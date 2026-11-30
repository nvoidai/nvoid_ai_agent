import { COUNTRIES, REGION_ALIASES, type CountryDef } from "./catalog/countries.js";

export const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

export interface City { id: string; name: string; cc: string; region: string; aliases: string[]; minor: boolean; state: string }
export const CITIES: City[] = COUNTRIES.flatMap((c) => c.cities.map((d): City => ({
  id: `${c.code}:${d.name.toLowerCase()}`, name: d.name, cc: c.code, region: `${c.code}:${d.region}`, minor: d.minor, state: d.state,
  aliases: (d.qualified ? d.aliases : [d.name, ...d.aliases]).map(norm), // a qualified-only city (Portland OR) is matched by its aliases, never by the bare name another place also has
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
  const t = norm(text).replace(/ new south wales /g, " nsw "); // "New South Wales" is Australia, not Wales
  for (const c of COUNTRY_ALIAS_N) if (c.aliases.some((a) => t.includes(a))) out.add(c.cc);
  return out;
}
export function citiesIn(text: string | undefined, cc?: string): City[] {
  if (!text) return [];
  const t = norm(text);
  const matchedAlias = new Map<City, string>();
  let found = (cc ? citiesOf.get(cc) ?? [] : CITIES).filter((c) => { const a = c.aliases.filter((x) => t.includes(x)).sort((x, y) => y.length - x.length)[0]; if (a) matchedAlias.set(c, a); return !!a; });
  // the same name in two countries: a longer, more specific match wins ("Birmingham, AL" is Alabama, not England; "London, Ontario" is not London)
  found = found.filter((c) => !found.some((o) => o.cc !== c.cc && matchedAlias.get(o)!.length > matchedAlias.get(c)!.length && matchedAlias.get(o)!.includes(matchedAlias.get(c)!)));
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
  const hit = pool.find((c) => c.aliases.some((a) => a === n)) ?? (cc ? pool.find((c) => norm(c.name) === n) : undefined) ?? pool.find((c) => c.aliases.some((a) => n.includes(a) && a.trim().length > 3));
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

// ------------------------------------------------------------------ states / provinces / regions
export interface StateRef { cc: string; slug: string; name: string }
const STATE_ALIASES = COUNTRIES.flatMap((c) => c.states.flatMap((s) => [s.name, ...s.aliases].map((a) => ({ cc: c.code, slug: s.slug, name: s.name, a: norm(a) })))).sort((x, y) => y.a.length - x.a.length); // longest first: "West Virginia" before "Virginia"
const STATE_BY = new Map(COUNTRIES.flatMap((c) => c.states.map((s) => [`${c.code}:${s.slug}`, { cc: c.code, slug: s.slug, name: s.name }] as const)));
const CODE_RE = new Map(COUNTRIES.filter((c) => c.states.some((s) => s.codes.length)).map((c) => [c.code, new RegExp(`(?:,|\\||\\()\\s*(${c.states.flatMap((s) => s.codes).join("|")})\\b\\s*(?=[\\d,)|]|$|usa\\b|us\\b|canada\\b|australia\\b|germany\\b)`, "i")] as const));
const CODE_TO_STATE = new Map(COUNTRIES.flatMap((c) => c.states.flatMap((s) => s.codes.map((code) => [`${c.code}:${code.toUpperCase()}`, s.slug] as const))));
const CITY_BY_ID = new Map(CITIES.map((c) => [c.id, c]));
export const stateRef = (cc: string, slug: string | null | undefined): StateRef | undefined => (slug ? STATE_BY.get(`${cc}:${slug}`) : undefined);

/** The state of a job in country `cc`: a state name or code in its location ("Austin, TX", "Bavaria"), else the state of its city. */
export function stateOf(cc: string, locationText: string, cityIds: string[] = []): StateRef | undefined {
  const t = norm(locationText);
  for (const x of STATE_ALIASES) if (x.cc === cc && t.includes(x.a)) return STATE_BY.get(`${cc}:${x.slug}`);
  const m = CODE_RE.get(cc)?.exec(locationText);
  const bySlug = m ? CODE_TO_STATE.get(`${cc}:${m[1].toUpperCase()}`) : undefined;
  if (bySlug) return STATE_BY.get(`${cc}:${bySlug}`);
  for (const id of cityIds) { const c = CITY_BY_ID.get(id); if (c && c.cc === cc) return STATE_BY.get(`${cc}:${c.state}`); }
  return undefined;
}
/** What the user typed as a state: "texas", "Tamil Nadu", "Bavaria", "bayern"; a 2-letter code only when the country is known ("TX" with country=US). Without a country the same name may exist twice (Punjab: India and Pakistan). */
export function resolveStates(input: string | undefined, cc?: string): StateRef[] {
  const raw = (input ?? "").trim(); if (!raw) return [];
  const n = norm(raw).trim(), slug = n.replace(/ /g, "-");
  const out = new Map<string, StateRef>();
  for (const x of STATE_ALIASES) if ((!cc || x.cc === cc) && (x.a.trim() === n || x.slug === slug)) out.set(`${x.cc}:${x.slug}`, STATE_BY.get(`${x.cc}:${x.slug}`)!);
  if (cc && raw.length <= 3) { const s = CODE_TO_STATE.get(`${cc}:${raw.toUpperCase()}`); if (s) out.set(`${cc}:${s}`, STATE_BY.get(`${cc}:${s}`)!); }
  return [...out.values()];
}

/** The country a state name points to when the text names no country ("Newcastle, New South Wales" is Australia, "Austin, Texas" is the US). The longest state name wins; a tie between two countries (Punjab) says nothing. */
export function countryByState(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = norm(text); let best = 0; const ccs = new Set<string>();
  for (const x of STATE_ALIASES) if (x.a.trim().length >= 5 && t.includes(x.a)) { const len = x.a.trim().length; if (len > best) { best = len; ccs.clear(); } if (len === best) ccs.add(x.cc); }
  return ccs.size === 1 ? [...ccs][0] : undefined;
}
