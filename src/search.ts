import { createHash } from "node:crypto";
import { resolveSkill } from "./catalog/skills.js";
import { config } from "./config.js";
import { getCountry, resolveCity, resolveCountry, resolveStates, type StateRef, type WantedPlace } from "./geo.js";
import { head, titleHeads } from "./indexing.js";
import { coSlug, JOB_TYPES, WORK_MODES } from "./normalize.js";
import { k, redis } from "./redis.js";
import { foldText, isGeneric, slugify, tokens } from "./titles.js";
import type { PublicJob, StoredJob } from "./types.js";
import { isPostgresPrimary } from "./postgres.js";
import { searchPostgresJobs } from "./postgres-search.js";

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
interface Tier { name: "exact" | "nearby" | "remote" | "country" | "all"; key: string; count: number }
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

const tmp = (...p: string[]) => k("qc", ...p);
async function inter(dest: string, keys: string[], ttl: number): Promise<string> {
  if (keys.length === 1) return keys[0];
  await redis.zinterstore(dest, keys.length, ...keys, "AGGREGATE", "MAX");
  await redis.expire(dest, ttl);
  return dest;
}
async function diff(dest: string, a: string, others: string[], ttl: number): Promise<string> {
  await redis.zdiffstore(dest, 1 + others.length, a, ...others);
  await redis.expire(dest, ttl);
  return dest;
}
const ZALL = () => k("z", "all");

export async function searchJobs(p: SearchParams): Promise<SearchResult> {
  if (isPostgresPrimary()) return searchPostgresJobs(p);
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
  const metaKey = tmp(qh, "meta");

  let tiers: Tier[] = [];
  let relaxed = false;
  const cached = await redis.get(metaKey);
  if (cached && !p.live) { const m = JSON.parse(cached); tiers = m.tiers; relaxed = m.relaxed; }
  else {
    const build = async (tokenKeys: string[], tag: string): Promise<Tier[]> => {
      const common = [...tokenKeys, ...skillSlugs.map((s) => k("z", "skill", s))];
      if (p.company) { // exact company first; otherwise every company that starts with it ("tata" -> Tata Consultancy, Tata Motors ...)
        const slug = coSlug(p.company), exact = k("z", "co", slug);
        if (slug && (await redis.exists(exact))) common.push(exact);
        else {
          const keys: string[] = []; let cur = "0";
          do { const [next, got] = await redis.scan(cur, "MATCH", k("z", "co", `${slug}-*`), "COUNT", 2000); cur = next; keys.push(...got); } while (cur !== "0" && keys.length < 50);
          if (!slug || !keys.length) common.push(tmp(qh, "empty"));
          else { const dst = tmp(qh, tag, "co"); await redis.zunionstore(dst, keys.length, ...keys.slice(0, 50), "AGGREGATE", "MAX"); await redis.expire(dst, ttl + 20); common.push(dst); }
        }
      }
      if (p.source) common.push(k("z", "src", p.source.toLowerCase()));
      if (p.addedAfter !== undefined) { const dst = tmp(qh, tag, "added"); await redis.zrangestore(dst, k("z", "added"), `(${p.addedAfter}`, "+inf", "BYSCORE"); await redis.expire(dst, ttl + 20); common.push(dst); }
      if (type) common.push(k("z", "type", type));
      if (mode && mode !== "remote") common.push(k("z", "mode", mode));
      if (sal && cur) { // pay overlaps the asked range: its top >= min and its bottom <= max (two score ranges over the pay sets, then intersected with everything else)
        if (sal.min !== undefined) { const dst = tmp(qh, tag, "smax"); await redis.zrangestore(dst, k("z", "smax", cur), sal.min, "+inf", "BYSCORE"); await redis.expire(dst, ttl + 20); common.push(dst); }
        if (sal.max !== undefined) { const dst = tmp(qh, tag, "smin"); await redis.zrangestore(dst, k("z", "smin", cur), "-inf", sal.max, "BYSCORE"); await redis.expire(dst, ttl + 20); common.push(dst); }
      }
      const withBase = async (loc: string[], name: string) => inter(tmp(qh, tag, name), [...common, ...loc], ttl + 20);
      const out: { name: Tier["name"]; key: string }[] = [];
      const hasLoc = !!(want.city || locWords.length || cc || states.length);
      const useInRemote = !!cc && mode === "remote"; // jobType=remote: a remote job counts when it can be done from that country (it names it, or says worldwide / APAC / EMEA ...). Otherwise a remote job counts only when its location is in the country
      const remoteBase = useInRemote ? k("z", "inremote", cc!) : k("z", "remote");
      if (!hasLoc) {
        if (remoteMode === "only") out.push({ name: "remote", key: await withBase([k("z", "remote")], "remote") });
        else out.push({ name: "all", key: common.length ? await withBase([], "all") : ZALL() });
      } else {
        let exactLoc: string, nearbyLoc: string | undefined;
        if (want.city && want.regionWide) exactLoc = k("z", "region", want.regionWide);
        else if (want.city) { exactLoc = k("z", "city", want.city.id); nearbyLoc = k("z", "region", want.city.region); }
        else if (locWords.length) exactLoc = await inter(tmp(qh, tag, "locq"), [...locWords.map((t) => k("z", "loc", t)), ...(cc ? [k("z", "cc", cc)] : [])], ttl + 20);
        else if (states.length) { const keys = states.map((x) => k("z", "state", `${x.cc}:${x.slug}`)); if (keys.length === 1) exactLoc = keys[0]; else { exactLoc = tmp(qh, tag, "states"); await redis.zunionstore(exactLoc, keys.length, ...keys, "AGGREGATE", "MAX"); await redis.expire(exactLoc, ttl + 20); } }
        else exactLoc = k("z", "cc", cc!);
        if (remoteMode !== "only") {
          out.push({ name: "exact", key: await withBase([exactLoc], "exact") });
          if (nearbyLoc) out.push({ name: "nearby", key: await withBase([await diff(tmp(qh, tag, "nearloc"), nearbyLoc, [exactLoc], ttl + 20)], "nearby") });
        }
        if (remoteMode === "include" || remoteMode === "only") {
          const excl = remoteMode === "only" ? [] : [exactLoc, ...(nearbyLoc ? [nearbyLoc] : [])];
          const remoteLoc = excl.length ? await diff(tmp(qh, tag, "remloc"), remoteBase, excl, ttl + 20) : remoteBase;
          const keys = [remoteLoc, ...(remoteMode === "only" && cc && !useInRemote ? [k("z", "cc", cc)] : [])];
          out.push({ name: "remote", key: await withBase(keys, "remote") });
        }
      }
      const min = p.postedDays ? Date.now() - p.postedDays * 86_400_000 : "-inf";
      const counted = await Promise.all(out.map(async (t) => ({ ...t, count: await redis.zcount(t.key, min, "+inf") })));
      return counted;
    };
    tiers = await build(heads.map((h) => k("z", "tok", h)), "a");
    if (!tiers.some((t) => t.count) && heads.length > 1) { // nothing matched ALL words: keep only the words that exist in the index and are specific ("java wizard" -> java)
      const cand = [...new Set(tokens(split.title).filter((t) => !isGeneric(t)).map(head))];
      const sizes = await Promise.all(cand.map((h) => redis.zcard(k("z", "tok", h))));
      const usable = cand.filter((_, i) => sizes[i] > 0);
      if (usable.length && usable.length < heads.length) {
        const t2 = await build(usable.map((h) => k("z", "tok", h)), "b");
        if (t2.some((t) => t.count)) { tiers = t2; relaxed = true; notes.push(`no job had every word of the title; showing jobs matching: ${usable.join(", ")}`); }
      }
    }
    await redis.set(metaKey, JSON.stringify({ tiers, relaxed }), "EX", Math.max(5, ttl));
  }

  const total = tiers.reduce((n, t) => n + t.count, 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;
  const min = p.postedDays ? Date.now() - p.postedDays * 86_400_000 : "-inf";
  const rows: { id: string; tier: Tier["name"] }[] = [];
  let skip = offset, need = limit;
  for (const t of tiers) {
    if (need <= 0) break;
    if (skip >= t.count) { skip -= t.count; continue; }
    const ids = await redis.zrevrangebyscore(t.key, "+inf", min, "LIMIT", skip, need);
    ids.forEach((id) => rows.push({ id, tier: t.name }));
    need -= ids.length; skip = 0;
  }
  const raw = rows.length ? await redis.mget(rows.map((r) => k("job", r.id))) : [];
  const jobs: PublicJob[] = [], matches: { title: "exact" | "related"; location: string }[] = [];
  raw.forEach((s, i) => {
    if (!s) return; // removed between index read and fetch
    const { _i, ...job } = JSON.parse(s) as StoredJob;
    jobs.push(job); if (p.explain) matches.push({ title: relaxed ? "related" : "exact", location: rows[i].tier });
  });
  const c = getCountry(cc ?? "");
  if (!total && split.title) notes.push("no matching jobs are indexed yet");
  return {
    query: { title: split.title || null, location: locText, country: c?.code ?? null, state: states.length === 1 ? states[0].name : null, skills: skillSlugs, company: p.company ?? null, type: type ?? mode ?? null, salary: sal && cur ? { min: sal.min ?? null, max: sal.max ?? null, currency: cur } : null },
    page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
    meta: { tiers: Object.fromEntries(tiers.map((t) => [t.name, t.count])), relaxed, indexed: await redis.zcard(ZALL()), notes, generatedAt: new Date().toISOString() },
    jobs, ...(p.explain ? { matches } : {}),
  };
}
