import { getCountry, resolveCity, resolveCountry, resolveStates, CITIES, type StateRef, type WantedPlace } from "./geo.js";
import { config } from "./config.js";
import { head, titleHeads } from "./indexing.js";
import { resolveSkill } from "./catalog/skills.js";
import { JOB_TYPES, WORK_MODES, coSlug } from "./normalize.js";
import { foldText, isGeneric, tokens } from "./titles.js";
import { fromPostgresRow, pgQuery } from "./postgres.js";
import type { PublicJob } from "./types.js";
import type { SearchParams, SearchResult } from "./search.js";

interface SqlTier { name: "exact" | "nearby" | "remote" | "country" | "all"; where: string[]; values: unknown[]; count: number }
const ANYWHERE = /^(worldwide|world wide|anywhere|global|globally|everywhere|world|any|all)$/i;
const REMOTE_PREFIX = /^(?:fully\\s+)?remote(?:\\s+only)?\\b[\\s,\\-–—/|]*(.*)$/i;

function splitTitleLocation(title: string, location?: string) {
  if (location?.trim()) return { title, location };
  const m = title.match(/^(.+?)\\s+(?:jobs\\s+)?(?:in|near|at)\\s+([^,]+(?:,\\s*[^,]+)?)$/i);
  if (m) {
    const w = resolveCity(m[2]);
    if (w.city || resolveCountry(m[2])) return { title: m[1].trim(), location: m[2].trim() };
  }
  return { title: title.replace(/\\s+jobs?$/i, "").trim(), location };
}

function makeBase(heads: string[], p: SearchParams, notes: string[], countryCode?: string, currency?: string) {
  const values: unknown[] = [];
  const where: string[] = [];
  const bind = (v: unknown) => { values.push(v); return `$${values.length}`; };
  for (const token of heads) where.push(`LOWER(title) LIKE '%' || ${bind(token.toLowerCase())} || '%'`);
  for (const skill of p.skills ?? []) where.push(`skills @> ${bind(JSON.stringify([skill]))}::jsonb`);
  if (p.company?.trim()) where.push(`LOWER(COALESCE(company,'')) LIKE ${bind(coSlug(p.company) ? p.company.trim().toLowerCase() + "%" : p.company.trim().toLowerCase() + "%")}`);
  if (p.source?.trim()) where.push(`LOWER(COALESCE(source->>'id','')) = ${bind(p.source.trim().toLowerCase())}`);
  if (p.addedAfter !== undefined) where.push(`first_seen > ${bind(new Date(p.addedAfter))}`);
  if (p.type?.trim()) {
    const typeIn = p.type.trim().toLowerCase().replace(/_/g, "-");
    if ((JOB_TYPES as readonly string[]).includes(typeIn)) where.push(`LOWER(COALESCE(job_type,'')) = ${bind(typeIn)}`);
    else if ((WORK_MODES as readonly string[]).includes(typeIn)) {
      if (typeIn === "remote") where.push("remote = TRUE");
      else where.push(`LOWER(COALESCE(work_mode,'')) = ${bind(typeIn)}`);
    } else notes.push(`jobType "${p.type.slice(0,30)}" is not supported and was ignored`);
  }
  const sal = p.salary && (p.salary.min !== undefined || p.salary.max !== undefined) ? p.salary : undefined;
  if (sal && currency) {
    where.push(`salary->>'currency' = ${bind(currency)}`);
    if (sal.min !== undefined) where.push(`COALESCE(NULLIF(salary->>'max','')::numeric, 0) >= ${bind(sal.min)}`);
    if (sal.max !== undefined) where.push(`COALESCE(NULLIF(salary->>'min','')::numeric, 999999999999) <= ${bind(sal.max)}`);
  } else if (sal && !currency) notes.push("salary was ignored: amounts are in the currency of a country, so pass country (or a location inside one)");
  if (p.postedDays && p.postedDays > 0) where.push(`COALESCE(posted_at, first_seen) >= ${bind(new Date(Date.now() - p.postedDays * 86_400_000))}`);
  return { where, values, bind };
}

function cityNames(region: string, cc: string, except?: string) {
  return [...new Set(CITIES.filter(c => c.cc === cc && c.region === region && (!except || c.id !== except)).map(c => c.name))];
}

function buildTier(
  name: SqlTier["name"], baseWhere: string[], baseValues: unknown[],
  location: { want: WantedPlace; locText: string | null; states: StateRef[]; locWords: string[]; cc?: string; remoteMode: "include"|"only"|"exclude"; mode?: string; city?: {id:string; name:string; region:string; cc:string}; nearbyNames: string[]; exactNames: string[] },
): Omit<SqlTier,"count"> {
  const where = [...baseWhere], values = [...baseValues];
  const bind = (v: unknown) => { values.push(v); return `$${values.length}`; };
  const { want, locText, states, locWords, cc, remoteMode, mode, city, nearbyNames, exactNames } = location;
  const hasLocation = !!(city || states.length || locWords.length || cc || locText);
  const needExact = name === "exact" || name === "nearby" || (name === "remote" && remoteMode === "include" && hasLocation);
  const needNearby = name === "nearby" || (name === "remote" && remoteMode === "include" && hasLocation);
  const exactParts: string[] = [];
  if (needExact) {
    if (city && want.regionWide) {
      exactParts.push(`LOWER(COALESCE(location->>'city','')) = ANY(${bind(exactNames.map(name => name.toLowerCase()))}::text[])`);
      exactParts.push(`location->>'country' = ${bind(cc ?? city.cc)}`);
    } else if (city) {
      exactParts.push(`LOWER(COALESCE(location->>'city','')) = LOWER(${bind(city.name)})`);
      exactParts.push(`location->>'country' = ${bind(cc ?? city.cc)}`);
    } else if (states.length) {
      exactParts.push(`LOWER(COALESCE(location->>'state','')) = ANY(${bind(states.map(s => s.name.toLowerCase()))}::text[])`);
      const stateCountries = [...new Set(states.map(s => s.cc))];
      exactParts.push(`location->>'country' = ANY(${bind(stateCountries)}::text[])`);
    } else if (locWords.length) {
      for (const word of locWords) exactParts.push(`LOWER(COALESCE(location->>'raw','')) LIKE '%' || ${bind(word)} || '%'`);
      if (cc) exactParts.push(`location->>'country' = ${bind(cc)}`);
    } else if (cc) {
      exactParts.push(`location->>'country' = ${bind(cc)}`);
    } else if (locText) {
      exactParts.push(`LOWER(COALESCE(location->>'raw','')) LIKE '%' || ${bind(locText.toLowerCase())} || '%'`);
    }
  }
  const nearbyParts: string[] = [];
  if (needNearby && city && nearbyNames.length) {
    nearbyParts.push(`LOWER(COALESCE(location->>'city','')) = ANY(${bind(nearbyNames.map(name => name.toLowerCase()))}::text[])`);
    nearbyParts.push(`location->>'country' = ${bind(city.cc)}`);
    if (exactParts.length) nearbyParts.push(`NOT (${exactParts.join(" AND ")})`);
  }

  const exactClause = exactParts.length ? `(${exactParts.join(" AND ")})` : "FALSE";
  const nearbyClause = nearbyParts.length ? `(${nearbyParts.join(" AND ")})` : "FALSE";
  if (!hasLocation) {
    if (name === "remote") where.push("remote = TRUE");
    else if (remoteMode === "exclude") where.push("remote = FALSE");
  } else if (name === "exact") {
    where.push(exactClause);
    if (remoteMode !== "only") where.push("remote = FALSE");
  } else if (name === "nearby") {
    where.push(nearbyClause);
    if (remoteMode !== "only") where.push("remote = FALSE");
  } else if (name === "remote") {
    if (remoteMode === "exclude") where.push("FALSE");
    else if (mode === "remote" && cc) where.push(`remote = TRUE AND remote_countries @> ${bind(JSON.stringify([cc]))}::jsonb`);
    else if (remoteMode === "only" && cc) where.push(`(remote = TRUE OR location->>'country' = ${bind(cc)})`);
    else where.push("remote = TRUE");
    if (remoteMode === "include" && hasLocation) where.push(`NOT (${exactClause} OR ${nearbyClause})`);
  }
  return { name, where, values };
}

async function countTier(tier: Omit<SqlTier,"count">): Promise<number> {
  const sql = `SELECT COUNT(*)::bigint AS n FROM monalisa.agent_jobs${tier.where.length ? " WHERE " + tier.where.join(" AND ") : ""}`;
  const r = await pgQuery(sql, tier.values);
  return Number(r.rows[0].n);
}

export async function searchPostgresJobs(p: SearchParams): Promise<SearchResult> {
  const limit = Math.min(config.maxLimit, Math.max(1, Math.floor(p.limit ?? 20)));
  const page = Math.max(1, Math.floor(p.page ?? 1));
  const notes: string[] = [];
  const split = splitTitleLocation((p.title ?? "").trim().slice(0, 120), p.location?.trim().slice(0, 100));
  let locText = split.location?.trim() || null;
  let remoteParam = p.remote;
  const remotePrefix = locText ? REMOTE_PREFIX.exec(locText) : null;
  if (remotePrefix) { remoteParam ??= "only"; locText = remotePrefix[1].trim() || null; }
  if (locText && ANYWHERE.test(locText)) locText = null;
  const heads = titleHeads(split.title);
  let country = resolveCountry(p.country);
  const locAsCountry = !country && locText ? resolveCountry(locText) : undefined;
  if (locAsCountry) { country = locAsCountry; locText = null; }
  if (p.country?.trim() && !country) notes.push(`country "${p.country.slice(0,40)}" is not in the catalog and was ignored`);
  const want: WantedPlace = locText ? resolveCity(locText, country?.code) : { cc: country?.code };
  const unresolvedSkills: string[] = [];
  const skillSlugs = (p.skills ?? []).map(s => { const r = resolveSkill(s); if (!r) unresolvedSkills.push(s); return r; }).filter((x): x is string => !!x);
  if (unresolvedSkills.length) notes.push(`unknown skill(s) ignored: ${unresolvedSkills.join(", ")}`);
  const states = !want.city && locText ? resolveStates(locText, want.cc ?? country?.code) : [];
  if (states.length) { locText = null; want.cityText = undefined; }
  const cc = want.cc ?? country?.code ?? (states.length === 1 ? states[0].cc : undefined);
  const currency = cc ? getCountry(cc)?.currency : undefined;
  const locWords = want.cityText ? [...new Set(foldText(want.cityText).split(" ").filter(t => t.length >= 3))] : [];
  const hasLoc = !!(want.city || locWords.length || cc || states.length);
  const typeIn = p.type?.trim().toLowerCase().replace(/_/g, "-");
  const mode = typeIn && (WORK_MODES as readonly string[]).includes(typeIn) ? typeIn : undefined;
  if (mode === "remote" && !remoteParam) remoteParam = "only";
  const remoteMode = (remoteParam ?? (locText || country || states.length ? "exclude" : "include")) as "include"|"only"|"exclude";
  const city = want.city;
  const exactNames = city ? (want.regionWide ? cityNames(want.regionWide, city.cc) : [city.name]) : [];
  const nearbyNames = city && !want.regionWide ? cityNames(city.region, city.cc, city.id) : [];
  const location = { want, locText, states, locWords, cc, remoteMode, mode, city, nearbyNames, exactNames };
  const useHeads = (titleTokens: string[]) => makeBase(titleTokens, { ...p, skills: skillSlugs }, notes, cc, currency);
  let base = useHeads(heads);
  let tiers: SqlTier[] = [];
  const names: SqlTier["name"][] = hasLoc
    ? [...(remoteMode !== "only" ? ["exact" as const] : []), ...(nearbyNames.length && remoteMode !== "only" ? ["nearby" as const] : []), ...(remoteMode !== "exclude" ? ["remote" as const] : [])]
    : [remoteMode === "only" ? "remote" : "all"];
  const countFor = async (baseWhere: string[], baseValues: unknown[]) => Promise.all(names.map(async name => {
    const t = buildTier(name, baseWhere, baseValues, location);
    return { ...t, count: await countTier(t) } as SqlTier;
  }));
  tiers = await countFor(base.where, base.values);

  let relaxed = false;
  if (!tiers.some(t => t.count) && heads.length > 1) {
    const candidates = [...new Set(tokens(split.title).filter(t => !isGeneric(t)).map(head))];
    const usable: string[] = [];
    for (const word of candidates) {
      const test = useHeads([word]);
      const t = buildTier(names[0], test.where, test.values, location);
      if (await countTier(t)) usable.push(word);
    }
    if (usable.length && usable.length < heads.length) {
      base = useHeads(usable);
      const retry = await countFor(base.where, base.values);
      if (retry.some(t => t.count)) { tiers = retry; relaxed = true; notes.push(`no job had every word of the title; showing jobs matching: ${usable.join(", ")}`); }
    }
  }

  const total = tiers.reduce((n,t) => n + t.count, 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  let skip = (page - 1) * limit, need = limit;
  const jobs: PublicJob[] = [];
  const matches: { title: "exact"|"related"; location: string }[] = [];
  for (const tier of tiers) {
    if (need <= 0) break;
    if (skip >= tier.count) { skip -= tier.count; continue; }
    const values = [...tier.values, need, skip];
    const sql = `
      SELECT * FROM monalisa.agent_jobs
      ${tier.where.length ? "WHERE " + tier.where.join(" AND ") : ""}
      ORDER BY COALESCE(posted_at, first_seen) DESC, first_seen DESC, id
      LIMIT $${values.length - 1} OFFSET $${values.length}
    `;
    const result = await pgQuery(sql, values);
    for (const row of result.rows) {
      const { _i, ...job } = fromPostgresRow(row);
      jobs.push(job);
      if (p.explain) matches.push({ title: relaxed ? "related" : "exact", location: tier.name });
    }
    need -= result.rows.length;
    skip = 0;
  }

  const indexed = await pgQuery("SELECT COUNT(*)::bigint AS n FROM monalisa.agent_jobs");
  const c = getCountry(cc ?? "");
  if (!total && split.title) notes.push("no matching jobs are indexed yet");
  const tierCounts = Object.fromEntries(tiers.map(t => [t.name, t.count]));
  return {
    query: {
      title: split.title || null, location: locText, country: c?.code ?? null,
      state: states.length === 1 ? states[0].name : null, skills: skillSlugs,
      company: p.company ?? null, type: typeIn ?? null,
      salary: p.salary && currency ? { min: p.salary.min ?? null, max: p.salary.max ?? null, currency } : null,
    },
    page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
    meta: { tiers: tierCounts, relaxed, indexed: Number(indexed.rows[0].n), notes, generatedAt: new Date().toISOString() },
    jobs, ...(p.explain ? { matches } : {}),
  };
}
