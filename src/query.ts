import { config } from "./config.js";
import { canonicalUrl, jobIdFor, type RawJob } from "./db.js";
import { describeLocation, getCountry, resolveCity, resolveCountry, type GeoLevel, type WantedPlace } from "./geo.js";
import { rate } from "./rank.js";
import { selectSources, type Source, type SourceCtx } from "./sources/index.js";
import { twoLine } from "./summary.js";
import { foldText, isGeneric, resolveTitle, slugify, tokens, type TitleEntry } from "./titles.js";

export interface PublicJob {
  id: string; title: string; company: string | null;
  location: { raw: string; city: string | null; countryCode: string | null };
  remote: boolean; match: { title: "exact" | "related"; location: GeoLevel }; score: number;
  summary: string; postedAt: string | null; employmentType: string | null;
  salary: { min: number | null; max: number | null; currency: string | null; raw: string | null } | null;
  source: { id: string; name: string; type: string }; url: string;
}
type Stored = PublicJob & { ts: number };
interface SrcStatus { status: "ok" | "error" | "timeout" | "pending"; count: number; ms: number; error?: string }
interface Entry { at: number; jobs: Stored[]; sources: Record<string, SrcStatus>; complete: boolean; widened: boolean; notes: string[] }

export interface JobsRequest { title: string; country?: string; city?: string; page?: number; limit?: number; includeRemote?: boolean; sort?: "relevance" | "date"; jsonld?: boolean }

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
export const cacheStats = () => ({ entries: cache.size, inflight: inflight.size });
export const clearCache = () => { cache.clear(); inflight.clear(); };

class Timeout extends Error {}
const withTimeout = <T>(p: Promise<T>, ms: number) => new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Timeout("timeout")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
const sleepRace = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);

interface Plan { titleText: string; entry?: TitleEntry; want: WantedPlace; includeRemote: boolean; notes: string[] }

function plan(req: JobsRequest): Plan {
  const { text, entry } = resolveTitle(req.title);
  const notes: string[] = [];
  let country = resolveCountry(req.country);
  if (req.country?.trim() && !country) notes.push(`country "${req.country.slice(0, 40)}" is not in the catalog and was ignored`);
  let want = resolveCity(req.city, country?.code);
  if (!country && want.cc) { country = getCountry(want.cc); notes.push(`country inferred from city: ${country?.name}`); }
  if (want.city && country && want.city.cc !== country.code) want = { cc: country.code, cityText: want.cityText };
  return { titleText: text, entry, want: { ...want, cc: country?.code ?? want.cc }, includeRemote: req.includeRemote !== false, notes };
}

const keyOf = (p: Plan) => [foldText(p.titleText), p.want.cc ?? "-", p.want.city?.id ?? foldText(p.want.cityText ?? ""), p.includeRemote ? "r" : "n"].join("|");

function fallbackQuery(p: Plan): string | undefined {
  const q = p.entry?.fallback ?? tokens(p.titleText).filter((t) => !isGeneric(t)).slice(-1)[0];
  return q && foldText(q) !== foldText(p.titleText) ? q : undefined;
}

class Pool {
  private jobs = new Map<string, Stored>(); private urls = new Set<string>(); private keys = new Set<string>();
  add(src: Source, raws: RawJob[], p: Plan, queryText: string, related: boolean): number {
    let n = 0;
    for (const r of raws) {
      if (!r?.url || !r?.title) continue;
      const url = canonicalUrl(r.url);
      const rated = rate({ title: queryText, want: p.want, includeRemote: p.includeRemote }, { title: r.title, description: r.description, location: r.location, remote: !!r.remote, postedAt: r.postedAt });
      if (!rated) continue;
      const loc = describeLocation(r.location, p.want.cc);
      const key = `${foldText(r.company ?? "")}|${foldText(r.title)}|${loc.city ?? foldText(r.location ?? "").slice(0, 20)}`;
      if (this.urls.has(url) || this.keys.has(key)) continue;
      this.urls.add(url); this.keys.add(key);
      const isRelated = related || rated.relevance < 0.8;
      const ts = Date.parse(r.postedAt ?? "");
      const salary = r.salaryMin || r.salaryMax || r.salary ? { min: r.salaryMin ?? null, max: r.salaryMax ?? null, currency: r.currency ?? null, raw: r.salary ?? null } : null;
      this.jobs.set(url, {
        id: jobIdFor(url), title: r.title.trim(), company: r.company?.trim() || null, location: loc, remote: !!r.remote, ts: Number.isFinite(ts) ? ts : 0,
        match: { title: isRelated ? "related" : "exact", location: rated.geo }, score: Math.round(rated.score * (related ? 0.75 : 1) * 10) / 10,
        summary: twoLine(r.description, `${r.title.trim()}${r.company ? " at " + r.company.trim() : ""}${r.location ? " · " + r.location.slice(0, 60) : ""}`),
        postedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : null, employmentType: r.employmentType ?? null, salary,
        source: { id: src.id, name: src.name, type: src.type }, url,
      });
      n++;
    }
    return n;
  }
  ranked(): Stored[] { return [...this.jobs.values()].sort((a, b) => b.score - a.score || b.ts - a.ts).slice(0, config.maxResults); }
}

function fanOut(entry: Entry, pool: Pool, sources: Source[], ctx: SourceCtx, p: Plan, queryText: string, related: boolean) {
  return Promise.allSettled(sources.map(async (s) => {
    const t = Date.now();
    try {
      const raws = await withTimeout(s.fetch(ctx), config.sourceTimeoutMs);
      const n = pool.add(s, raws, p, queryText, related);
      if (!related) entry.sources[s.id] = { status: "ok", count: n, ms: Date.now() - t };
      else if (entry.sources[s.id]) entry.sources[s.id].count += n;
    } catch (e) {
      if (!related) entry.sources[s.id] = { status: e instanceof Timeout ? "timeout" : "error", count: 0, ms: Date.now() - t, error: e instanceof Timeout ? undefined : String((e as Error).message).slice(0, 100) };
    }
  }));
}

async function build(p: Plan): Promise<Entry> {
  const entry: Entry = { at: Date.now(), jobs: [], sources: {}, complete: false, widened: false, notes: [] };
  const pool = new Pool();
  const sources = selectSources(p.want.cc);
  const ctx: SourceCtx = { q: p.titleText, cc: p.want.cc, city: p.want.city, cityText: p.want.cityText };
  for (const s of sources) entry.sources[s.id] = { status: "pending", count: 0, ms: 0 };

  const main = fanOut(entry, pool, sources, ctx, p, p.titleText, false);
  await sleepRace(main, config.fastDeadlineMs);
  entry.jobs = pool.ranked();

  let widenDone: Promise<unknown> = Promise.resolve();
  const fb = fallbackQuery(p);
  if (entry.jobs.length < config.minResults && fb) {
    entry.widened = true;
    entry.notes.push(`few exact results: also searched the related title "${fb}"`);
    const wide = fanOut(entry, pool, sources, { ...ctx, q: fb }, p, fb, true);
    widenDone = wide;
    await sleepRace(wide, config.relatedDeadlineMs);
    entry.jobs = pool.ranked();
  }
  // slow sources keep running: they complete the entry for the next request instead of delaying this one
  Promise.all([main, widenDone]).then(() => { entry.jobs = pool.ranked(); entry.complete = true; });
  await Promise.resolve();
  entry.complete = Object.values(entry.sources).every((s) => s.status !== "pending");
  return entry;
}

async function ensure(key: string, p: Plan): Promise<{ entry: Entry; cached: boolean; stale: boolean }> {
  const hit = cache.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < config.cacheTtlMs) return { entry: hit, cached: true, stale: false };
  let pending = inflight.get(key);
  if (!pending) { pending = build(p).finally(() => inflight.delete(key)); inflight.set(key, pending); }
  const entry = await pending;
  const net = selectSources(p.want.cc).filter((s) => s.type !== "board").map((s) => entry.sources[s.id]);
  const allFailed = !entry.jobs.length && net.length > 0 && net.every((s) => s && (s.status === "error" || s.status === "timeout"));
  if (allFailed && hit && age < config.staleMaxMs) return { entry: hit, cached: true, stale: true };
  cache.delete(key); cache.set(key, entry);
  while (cache.size > config.cacheMaxEntries) cache.delete(cache.keys().next().value as string);
  return { entry, cached: false, stale: false };
}

export async function findJobs(req: JobsRequest) {
  const p = plan(req);
  if (!tokens(p.titleText).length) throw Object.assign(new Error("title is required"), { status: 400 });
  const { entry, cached, stale } = await ensure(keyOf(p), p);

  const limit = Math.min(50, Math.max(1, Math.floor(req.limit ?? 20)));
  const total = entry.jobs.length, totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.max(1, Math.floor(req.page ?? 1));
  const list = req.sort === "date" ? [...entry.jobs].sort((a, b) => b.ts - a.ts || b.score - a.score) : entry.jobs;
  const jobs: PublicJob[] = list.slice((page - 1) * limit, page * limit).map(({ ts, ...j }) => j);

  const count = (f: (j: Stored) => boolean) => entry.jobs.filter(f).length;
  const exact = count((j) => j.match.title === "exact" && (j.match.location === "exact" || j.match.location === "nearby"));
  const country = getCountry(p.want.cc ?? "");
  const out = {
    query: {
      title: p.titleText, titleSlug: slugify(p.titleText), category: p.entry?.categoryName ?? null,
      country: country ? { code: country.code, name: country.name } : null,
      city: p.want.city ? { name: p.want.city.name, slug: slugify(p.want.city.name) } : p.want.cityText ? { name: p.want.cityText, slug: slugify(p.want.cityText) } : null,
      remote: p.includeRemote, sort: req.sort ?? "relevance",
    },
    page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1,
    meta: {
      exactMatches: exact,
      fallback: exact >= config.minResults ? null : entry.widened ? "related_title" : count((j) => j.match.location === "remote") ? "remote" : count((j) => j.match.location === "country") ? "country" : count((j) => j.match.location === "nearby") ? "nearby" : null,
      counts: { exact, nearby: count((j) => j.match.location === "nearby"), country: count((j) => j.match.location === "country"), remote: count((j) => j.match.location === "remote"), relatedTitle: count((j) => j.match.title === "related") },
      complete: entry.complete, cached, stale, generatedAt: new Date(entry.at).toISOString(), expiresAt: new Date(entry.at + config.cacheTtlMs).toISOString(),
      sources: entry.sources, notes: [...p.notes, ...entry.notes, ...(stale ? ["all sources failed; served the last good result"] : []), ...(total === 0 ? ["no public jobs found for this title right now"] : [])],
    },
    jobs,
  };
  return req.jsonld ? { ...out, jsonld: itemList(out.query.title, out.query.city?.name, jobs, total, (page - 1) * limit) } : out;
}

/** schema.org ItemList for a listing page (the correct markup for pages that link out to jobs elsewhere). */
function itemList(title: string, city: string | undefined, jobs: PublicJob[], total: number, offset: number) {
  return {
    "@context": "https://schema.org", "@type": "ItemList", name: `${title} jobs${city ? " in " + city : ""}`, numberOfItems: total,
    itemListElement: jobs.map((j, i) => ({ "@type": "ListItem", position: offset + i + 1, url: j.url, name: `${j.title}${j.company ? " - " + j.company : ""}` })),
  };
}
