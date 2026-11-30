import { createHash } from "node:crypto";
import { SKILLS, getSkill } from "../catalog/skills.js";
import { config } from "../config.js";
import { crawlCompany } from "../crawl/crawler.js";
import { runDiscovery } from "../discover/index.js";
import { CITIES, resolveCity, resolveCountry } from "../geo.js";
import { k, redis } from "../redis.js";
import { getCompany, listCompanies, loadSeedFile } from "../registry.js";
import { ALL_SOURCES, getSource, ref, type Source } from "../sources/index.js";
import { sweepExpired, upsertJobs } from "../store.js";
import type { Emit } from "../types.js";

export const SCHED = () => k("sched");
const HOUR = 3_600_000, DAY = 24 * HOUR;
export interface Outcome { found: number; added: number; status: string; nextMs: number; drop?: boolean }
const jitter = (ms: number) => Math.round(ms * (0.9 + Math.random() * 0.2));

// ---------- task ids:  board|<company key>  feed|<source>  skill|<source>|<skill>|<geo>  discover|<cc|domains|web>  seed|  sweep|  ondemand|<hash>
// A source that only covers a country outside FOCUS_COUNTRIES is not worth a single request: those jobs would be rejected anyway.
const inFocus = (cc: string) => !config.focusCountries.length || config.focusCountries.includes(cc);
const geoIds = (src: Source): { cc?: string; id: string }[] => src.countries ? src.countries.filter(inFocus).map((cc) => ({ cc, id: `cc:${cc}` })) : [{ id: "all" }];

export function matrixTaskIds(): string[] {
  const out: string[] = [];
  const skills = SKILLS.map((s) => s.slug);
  for (const src of ALL_SOURCES) {
    if (!src.search) continue;
    if (src.id === "web") continue; // handled below: opt-in
    for (const g of geoIds(src)) for (const s of skills) out.push(`skill|${src.id}|${s}|${g.id}`);
    // `deep` = a national job API with no bulk export (Germany's Bundesagentur): every skill x EVERY catalogued city, so the whole country is walked in slices
    if (src.cityLevel) for (const cc of (src.countries ?? []).filter(inFocus)) for (const city of CITIES.filter((c) => c.cc === cc && (src.deep || !c.minor)).slice(0, src.deep ? 1000 : 12)) for (const s of src.deep ? skills : skills.slice(0, config.matrixCitySkills)) out.push(`skill|${src.id}|${s}|${city.id}`);
  }
  if (config.webSearch) for (const cc of ["IN", "AE", "SA", "PK", "AU", "US", "GB", "CA"].filter(inFocus)) for (const city of CITIES.filter((c) => c.cc === cc && !c.minor).slice(0, 6)) for (const s of skills.slice(0, config.matrixCitySkills)) out.push(`skill|web|${s}|${city.id}`);
  return out;
}

/** Make sure every recurring task exists in the queue. Adding is idempotent (ZADD NX): running it again never reschedules anything. */
export async function seedTasks(): Promise<{ boards: number; matrix: number }> {
  const now = Date.now();
  const add = async (items: [string, number][]) => { for (let i = 0; i < items.length; i += 1000) { const p = redis.pipeline(); for (const [id, due] of items.slice(i, i + 1000)) p.zadd(SCHED(), "NX", due, id); await p.exec(); } };
  const fixed: [string, number][] = [["seed|", now], ["sweep|", now + HOUR], ["discover|cc", now + 30_000], ["discover|domains", now + 60_000], ...(config.webSearch ? [["discover|web", now + 5 * 60_000] as [string, number]] : [])];
  for (const s of ALL_SOURCES) if (s.bulk) fixed.push([`feed|${s.id}`, now]);
  await add(fixed);
  const boards = await syncBoardTasks();
  let matrix = 0;
  if (config.matrixEnabled) { const ids = matrixTaskIds(); matrix = ids.length; await add(ids.map((id, i) => [id, now + 60_000 + i * 1500])); }
  return { boards, matrix };
}
export async function syncBoardTasks(): Promise<number> {
  const cos = await listCompanies(), now = Date.now();
  for (let i = 0; i < cos.length; i += 1000) { const p = redis.pipeline(); for (const c of cos.slice(i, i + 1000)) p.zadd(SCHED(), "NX", now, `board|${c.key}`); await p.exec(); }
  return cos.length;
}

/** A search the user made that found nothing: crawl it soon so the next person gets results. Rate-limited and de-duplicated. */
export async function enqueueOnDemand(title: string, location?: string): Promise<boolean> {
  const hash = createHash("sha1").update(`${title.toLowerCase()}|${(location ?? "").toLowerCase()}`).digest("hex").slice(0, 14);
  const bucket = k("ondemand", "n", String(Math.floor(Date.now() / HOUR)));
  if ((await redis.get(k("ondemand", "done", hash))) || (await redis.incr(bucket)) > config.onDemandPerHour) return false;
  await redis.expire(bucket, 7200);
  await redis.hset(k("ondemand"), hash, JSON.stringify({ title, location }));
  await redis.set(k("ondemand", "done", hash), "1", "EX", 6 * 3600);
  return (await redis.zadd(SCHED(), "NX", Date.now(), `ondemand|${hash}`)) === 1;
}

function collector(src: Source, acc: { found: number; added: number }, ctx = {}): Emit {
  return async (jobs) => { const r = await upsertJobs(jobs, ref(src), ctx); acc.found += r.ids.length; acc.added += r.added; };
}
async function runSearch(src: Source, term: string, cc: string | undefined, cityId: string | undefined, acc: { found: number; added: number }) {
  const city = cityId ? CITIES.find((c) => c.id === cityId) : undefined;
  await src.search!({ term, cc: city?.cc ?? cc, city, cityText: city?.name }, collector(src, acc));
}

export async function runTask(id: string): Promise<Outcome> {
  const cut = id.indexOf("|"), type = id.slice(0, cut), rest = id.slice(cut + 1);
  const acc = { found: 0, added: 0 };
  switch (type) {
    case "board": {
      const c = await getCompany(rest);
      if (!c) return { found: 0, added: 0, status: "company removed", nextMs: 365 * DAY };
      const r = await crawlCompany(c);
      if (r.renamed) return { found: r.found, added: r.added, status: r.status, nextMs: 0, drop: true }; // its board now has its own task
      if (r.status === "no job board") return { found: 0, added: 0, status: r.status, nextMs: jitter(30 * DAY) }; // not an error: look again next month
      const bad = r.status !== "ok";
      const fails = bad ? await redis.hincrby(k("sched", "fail"), id, 1) : (await redis.hdel(k("sched", "fail"), id), 0);
      return { found: r.found, added: r.added, status: r.status, nextMs: bad ? Math.min(7 * DAY, HOUR * 2 ** Math.min(fails, 7)) : jitter(r.found > 0 ? config.hotBoardHours * HOUR : config.coldBoardDays * DAY) };
    }
    case "feed": {
      const s = getSource(rest); if (!s?.bulk) return { found: 0, added: 0, status: "unknown feed", nextMs: 365 * DAY };
      try { await s.bulk(collector(s, acc)); } catch (e) { return { ...acc, status: "error: " + (e as Error).message.slice(0, 120), nextMs: HOUR }; }
      return { ...acc, status: "ok", nextMs: jitter((s.id === "remotive" ? 12 : config.feedRefreshHours) * HOUR) };
    }
    case "skill": {
      const [sid, slug, geo] = rest.split("|"); const s = getSource(sid), sk = getSkill(slug);
      if (!s?.search || !sk) return { found: 0, added: 0, status: "unknown task", nextMs: 365 * DAY };
      try { await runSearch(s, sk.name, geo.startsWith("cc:") ? geo.slice(3) : undefined, geo.includes(":") && !geo.startsWith("cc:") ? geo : undefined, acc); }
      catch (e) { return { ...acc, status: "error: " + (e as Error).message.slice(0, 120), nextMs: 6 * HOUR }; }
      return { ...acc, status: "ok", nextMs: jitter(config.matrixRefreshDays * DAY) };
    }
    case "ondemand": {
      const q = JSON.parse((await redis.hget(k("ondemand"), rest)) ?? "{}") as { title?: string; location?: string };
      if (!q.title) return { found: 0, added: 0, status: "gone", nextMs: 365 * DAY };
      const w = q.location ? resolveCity(q.location) : {}; const cc = (w as any).cc ?? resolveCountry(q.location)?.code;
      for (const s of ALL_SOURCES) {
        if (!s.search || (s.id === "web" && !config.webSearch) || (s.countries && (!cc || !s.countries.includes(cc)))) continue;
        try { await runSearch(s, q.title, cc, (w as any).city?.id, acc); } catch { /* one source failing never stops the rest */ }
      }
      await redis.hdel(k("ondemand"), rest);
      return { ...acc, status: "ok", nextMs: 365 * DAY }; // one-shot: parked far in the future, then removed by the worker
    }
    case "discover": {
      const r = await runDiscovery({ cc: rest === "cc", domains: rest === "domains", web: rest === "web" });
      const boards = await syncBoardTasks();
      return { found: boards, added: 0, status: "ok " + JSON.stringify(r).slice(0, 200), nextMs: jitter(config.discoverEveryDays * DAY) };
    }
    case "seed": { const n = await loadSeedFile(); const b = await syncBoardTasks(); return { found: n, added: b, status: "ok", nextMs: 6 * HOUR }; }
    case "sweep": { const n = await sweepExpired(); return { found: 0, added: 0, status: `removed ${n} expired`, nextMs: HOUR }; }
    default: return { found: 0, added: 0, status: "unknown task type", nextMs: 365 * DAY };
  }
}

/** Make tasks of the given kinds due right now (used by `npm run crawl` and POST /agent/crawl/run). */
export async function forceDue(kinds: string[]): Promise<number> {
  const all = await redis.zrange(SCHED(), 0, -1);
  const pick = all.filter((id) => kinds.includes(id.slice(0, id.indexOf("|"))));
  const now = Date.now();
  for (let i = 0; i < pick.length; i += 1000) { const p = redis.pipeline(); for (const id of pick.slice(i, i + 1000)) p.zadd(SCHED(), "XX", now, id); await p.exec(); }
  return pick.length;
}
