import { createHash } from "node:crypto";
import { resolveSkill } from "./catalog/skills.js";
import { config } from "./config.js";
import { getCountry, resolveCity, resolveCountry, resolveStates, type StateRef, type WantedPlace } from "./geo.js";
import { head, titleHeads } from "./indexing.js";
import { coSlug, JOB_TYPES, WORK_MODES } from "./normalize.js";
import { query } from "./db.js";
import { foldText, isGeneric, slugify, tokens } from "./titles.js";
import type { PublicJob, StoredJob } from "./types.js";

export interface SearchParams {
  title?: string; location?: string; country?: string; skills?: string[]; company?: string; source?: string;
  remote?: "include" | "only" | "exclude"; postedDays?: number; page?: number; limit?: number;
  /** full-time | part-time | contract | internship | freelance | temporary, or remote | hybrid | onsite */
  type?: string;
  /** annual pay, in the currency of `country` */
  salary?: { min?: number; max?: number };
  /** only jobs WE found after this time (ms): "new since your last visit" */
  addedAfter?: number;
  /** also return, per job, how well it matched (used by the recommendation) */
  explain?: boolean;
  /** skip the short result cache: a job found a second ago must be in the answer */
  live?: boolean;
}
interface Tier { name: "exact" | "nearby" | "remote" | "country" | "all"; conds: Cond[]; count: number }
export interface SearchResult {
  query: { title: string | null; location: string | null; country: string | null; state: string | null; skills: string[]; company: string | null; type: string | null; salary: { min: number | null; max: number | null; currency: string } | null };
  page: number; limit: number; total: number; totalPages: number; hasNext: boolean; hasPrev: boolean;
  meta: { tiers: Record<string, number>; relaxed: boolean; indexed: number; notes: string[]; generatedAt: string };
  jobs: PublicJob[];
  matches?: { title: "exact" | "related"; location: string }[];
}

const ANYWHERE = /^(worldwide|world wide|anywhere|global|globally|everywhere|world|any|all)$/i;
const REMOTE_PREFIX = /^(?:fully\s+)?remote(?:\s+only)?\b[\s,\-–—/|]*(.*)$/i;

/** "java developer in noida" typed into the title box -> title + location, when the tail is a place we know. */
export function splitTitleLocation(title: string, location?: string): { title: string; location?: string } {
  if (location?.trim()) return { title, location };
  const m = title.match(/^(.+?)\s+(?:jobs\s+)?(?:in|near|at)\s+([^,]+(?:,\s*[^,]+)?)$/i);
  if (m) {
    const w = resolveCity(m[2]);
    if (w.city || resolveCountry(m[2])) return { title: m[1].trim(), location: m[2].trim() };
  }
  return { title: title.replace(/\s+jobs?$/i, "").trim(), location };
}

// ---------------------------------------------------------------- query building
// A filter is a SQL fragment with ? placeholders; they are numbered when the query is assembled.
interface Cond { sql: string; vals: unknown[] }
const cond = (sql: string, ...vals: unknown[]): Cond => ({ sql, vals });
const not = (c: Cond): Cond => ({ sql: `NOT (${c.sql})`, vals: c.vals });
const hasAll = (col: string, vals: string[]) => cond(`${col} @> ?::text[]`, vals);
function assemble(conds: Cond[]): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const parts = conds.map((c) => { let i = 0; return c.sql.replace(/\?/g, () => { params.push(c.vals[i++]); return `$${params.length}`; }); });
  return { where: parts.length ? parts.join(" AND ") : "TRUE", params };
}

// counts of a query are reused for a few seconds (QUERY_CACHE_SECONDS): paging through a result does not recount it every time
const cache = new Map<string, { at: number; tiers: Tier[]; relaxed: boolean }>();
let totalCache = { at: 0, n: 0 };
async function indexedCount(): Promise<number> {
  if (Date.now() - totalCache.at > 30_000) totalCache = { at: Date.now(), n: Number((await query(`SELECT count(*) AS n FROM jobs`)).rows[0].n) };
  return totalCache.n;
}
export const clearSearchCache = () => { cache.clear(); totalCache = { at: 0, n: 0 }; };

export async function searchJobs(p: SearchParams): Promise<SearchResult> {
  const limit = Math.min(config.maxLimit, Math.max(1, Math.floor(p.limit ?? 20)));
  const page = Math.max(1, Math.floor(p.page ?? 1));
  const notes: string[] = [];
  const ttl = config.queryCacheSeconds;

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
  if (p.country?.trim() && !country) notes.push(`country "${p.country.slice(0, 40)}" is not in the catalog and was ignored`);
  const want: WantedPlace = locText ? resolveCity(locText, country?.code) : { cc: country?.code };
  const unresolvedSkills: string[] = [];
  const skillSlugs = (p.skills ?? []).map((s) => { const r = resolveSkill(s); if (!r) unresolvedSkills.push(s); return r; }).filter((s): s is string => !!s);
  if (unresolvedSkills.length) notes.push(`unknown skill(s) ignored: ${unresolvedSkills.join(", ")}`);
  // states / provinces: "Texas", "Bavaria", "Maharashtra" typed into the location box
  let states: StateRef[] = [];
  if (!want.city && locText) { const found = resolveStates(locText, want.cc ?? country?.code); if (found.length) { states = found; locText = null; want.cityText = undefined; } }
  const stateCc = new Set(states.map((x) => x.cc));
  const typeIn = p.type?.trim().toLowerCase().replace(/_/g, "-");
  let type: string | undefined, mode: string | undefined;
  if (typeIn) { if (JOB_TYPES.includes(typeIn as never)) type = typeIn; else if (WORK_MODES.includes(typeIn as never)) mode = typeIn; else notes.push(`jobType "${p.type!.slice(0, 30)}" is not one of ${[...JOB_TYPES, ...WORK_MODES].join(", ")} and was ignored`); }
  if (mode === "remote" && !remoteParam) remoteParam = "only";
  const locWords = want.cityText ? [...new Set(foldText(want.cityText).split(" ").filter((t) => t.length >= 3))] : [];
  const remoteMode = remoteParam ?? (locText || country || states.length ? "exclude" : "include");
  const cc = want.cc ?? country?.code ?? (stateCc.size === 1 ? [...stateCc][0] : undefined);
  const cur = cc ? getCountry(cc)?.currency : undefined;
  const sal = p.salary && (p.salary.min !== undefined || p.salary.max !== undefined) ? p.salary : undefined;
  if (sal && !cur) notes.push("salary was ignored: amounts are in the currency of a country, so pass country (or a location inside one)");

  const norm = JSON.stringify([p.addedAfter, heads, locText && foldText(locText), cc, skillSlugs, p.company && coSlug(p.company), p.source, remoteMode, p.postedDays, states.map((x) => `${x.cc}:${x.slug}`), type, mode, sal && cur ? [cur, sal.min, sal.max] : null]);
  const qh = createHash("sha1").update(norm).digest("hex").slice(0, 16);
  const minTs = p.postedDays ? Date.now() - p.postedDays * 86_400_000 : undefined;
  const postedCond = minTs !== undefined ? [cond("ts >= ?", minTs)] : [];

  let tiers: Tier[] = [];
  let relaxed = false;
  const hit = cache.get(qh);
  if (hit && !p.live && Date.now() - hit.at < Math.max(5, ttl) * 1000) { tiers = hit.tiers; relaxed = hit.relaxed; }
  else {
    const build = async (tokens_: string[]): Promise<Tier[]> => {
      const common: Cond[] = [];
      if (tokens_.length) common.push(hasAll("tok", tokens_));
      if (skillSlugs.length) common.push(hasAll("skill", skillSlugs));
      if (p.company) { // exact company first; otherwise every company that starts with it ("tata" -> Tata Consultancy, Tata Motors ...)
        const slug = coSlug(p.company);
        if (!slug) common.push(cond("FALSE"));
        else if ((await query(`SELECT 1 FROM jobs WHERE co = $1 LIMIT 1`, [slug])).rowCount) common.push(cond("co = ?", slug));
        else common.push(cond("co LIKE ?", `${slug.replace(/[\\%_]/g, "\\$&")}-%`));
      }
      if (p.source) common.push(cond("src = ?", p.source.toLowerCase()));
      if (p.addedAfter !== undefined) common.push(cond("added_at > ?", p.addedAfter));
      if (type) common.push(cond("job_type = ?", type));
      if (mode && mode !== "remote") common.push(cond("work_mode = ?", mode));
      if (sal && cur) { // pay overlaps the asked range: its top >= min and its bottom <= max
        common.push(cond("sal_cur = ?", cur));
        if (sal.min !== undefined) common.push(cond("sal_max >= ?", sal.min));
        if (sal.max !== undefined) common.push(cond("sal_min <= ?", sal.max));
      }
      const out: { name: Tier["name"]; conds: Cond[] }[] = [];
      const hasLoc = !!(want.city || locWords.length || cc || states.length);
      const useInRemote = !!cc && mode === "remote"; // jobType=remote: a remote job counts when it can be done from that country (it names it, or says worldwide / APAC / EMEA ...). Otherwise a remote job counts only when its location is in the country
      const remoteBase = useInRemote ? hasAll("in_remote", [cc!]) : cond("remote");
      if (!hasLoc) {
        if (remoteMode === "only") out.push({ name: "remote", conds: [cond("remote")] });
        else out.push({ name: "all", conds: [] });
      } else {
        let exactLoc: Cond, nearbyLoc: Cond | undefined;
        if (want.city && want.regionWide) exactLoc = hasAll("region", [want.regionWide]);
        else if (want.city) { exactLoc = hasAll("city", [want.city.id]); nearbyLoc = hasAll("region", [want.city.region]); }
        else if (locWords.length) exactLoc = cond(`loc @> ?::text[]${cc ? " AND ccs @> ?::text[]" : ""}`, locWords, ...(cc ? [[cc]] : []));
        else if (states.length) exactLoc = cond("state = ANY(?::text[])", states.map((x) => `${x.cc}:${x.slug}`));
        else exactLoc = hasAll("ccs", [cc!]);
        if (remoteMode !== "only") {
          out.push({ name: "exact", conds: [exactLoc] });
          if (nearbyLoc) out.push({ name: "nearby", conds: [nearbyLoc, not(exactLoc)] });
        }
        if (remoteMode === "include" || remoteMode === "only") {
          const excl = remoteMode === "only" ? [] : [exactLoc, ...(nearbyLoc ? [nearbyLoc] : [])];
          out.push({ name: "remote", conds: [remoteBase, ...excl.map(not), ...(remoteMode === "only" && cc && !useInRemote ? [hasAll("ccs", [cc])] : [])] });
        }
      }
      return Promise.all(out.map(async (t) => {
        const all = [...common, ...t.conds, ...postedCond], { where, params } = assemble(all);
        const count = Number((await query(`SELECT count(*) AS n FROM jobs WHERE ${where}`, params)).rows[0].n);
        return { name: t.name, conds: all, count } as Tier;
      }));
    };
    tiers = await build(heads);
    if (!tiers.some((t) => t.count) && heads.length > 1) { // nothing matched ALL words: keep only the words that exist in the index and are specific ("java wizard" -> java)
      const cand = [...new Set(tokens(split.title).filter((t) => !isGeneric(t)).map(head))];
      const known = new Set((await query<{ t: string }>(`SELECT DISTINCT t FROM (SELECT unnest(tok) AS t FROM jobs WHERE tok && $1::text[]) x WHERE t = ANY($1::text[])`, [cand])).rows.map((r) => r.t));
      const usable = cand.filter((h) => known.has(h));
      if (usable.length && usable.length < heads.length) {
        const t2 = await build(usable);
        if (t2.some((t) => t.count)) { tiers = t2; relaxed = true; notes.push(`no job had every word of the title; showing jobs matching: ${usable.join(", ")}`); }
      }
    }
    if (cache.size > 500) cache.clear();
    cache.set(qh, { at: Date.now(), tiers, relaxed });
  }

  const total = tiers.reduce((n, t) => n + t.count, 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;
  const rows: { data: StoredJob; tier: Tier["name"] }[] = [];
  let skip = offset, need = limit;
  for (const t of tiers) {
    if (need <= 0) break;
    if (skip >= t.count) { skip -= t.count; continue; }
    const { where, params } = assemble(t.conds);
    const r = await query<{ data: StoredJob }>(`SELECT data FROM jobs WHERE ${where} ORDER BY ts DESC, id DESC LIMIT ${Number(need)} OFFSET ${Number(skip)}`, params);
    r.rows.forEach((x) => rows.push({ data: x.data, tier: t.name }));
    need -= r.rows.length; skip = 0;
  }
  const jobs: PublicJob[] = [], matches: { title: "exact" | "related"; location: string }[] = [];
  for (const r of rows) {
    const { _i, ...job } = r.data;
    jobs.push(job); if (p.explain) matches.push({ title: relaxed ? "related" : "exact", location: r.tier });
  }
  const c = getCountry(cc ?? "");
  if (!total && split.title) notes.push("no matching jobs are indexed yet");
  return {
    query: { title: split.title || null, location: locText, country: c?.code ?? null, state: states.length === 1 ? states[0].name : null, skills: skillSlugs, company: p.company ?? null, type: type ?? mode ?? null, salary: sal && cur ? { min: sal.min ?? null, max: sal.max ?? null, currency: cur } : null },
    page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
    meta: { tiers: Object.fromEntries(tiers.map((t) => [t.name, t.count])), relaxed, indexed: await indexedCount(), notes, generatedAt: new Date().toISOString() },
    jobs, ...(p.explain ? { matches } : {}),
  };
}
