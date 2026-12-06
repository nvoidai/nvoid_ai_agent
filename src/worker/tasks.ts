import { createHash } from "node:crypto";
import { SKILLS, getSkill } from "../catalog/skills.js";
import { config } from "../config.js";
import { crawlCompany } from "../crawl/crawler.js";
import { runDiscovery } from "../discover/index.js";
import { CITIES, resolveCity, resolveCountry } from "../geo.js";
import { query } from "../db.js";
import { addTasks, bumpFails, clearFails, forceDue as forceDueTasks } from "../queue.js";
import { getCompany, listCompanies, loadSeedFile } from "../registry.js";
import { ALL_SOURCES, getSource, ref, type Source } from "../sources/index.js";
import { sweepExpired, upsertJobs } from "../store.js";
import type { Emit } from "../types.js";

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

/** Make sure every recurring task exists in the queue. Adding is idempotent (INSERT ... ON CONFLICT DO NOTHING): running it again never reschedules anything. */
export async function seedTasks(): Promise<{ boards: number; matrix: number }> {
  const now = Date.now();
  const fixed: [string, number][] = [["seed|", now], ["sweep|", now + HOUR], ["discover|cc", now + 30_000], ["discover|domains", now + 60_000], ...(config.webSearch ? [["discover|web", now + 5 * 60_000] as [string, number]] : [])];
  for (const s of ALL_SOURCES) if (s.bulk) fixed.push([`feed|${s.id}`, now]);
  await addTasks(fixed);
  const boards = await syncBoardTasks();
  let matrix = 0;
  if (config.matrixEnabled) { const ids = matrixTaskIds(); matrix = ids.length; await addTasks(ids.map((id, i) => [id, now + 60_000 + i * 1500])); }
  return { boards, matrix };
}
export async function syncBoardTasks(): Promise<number> {
  const cos = await listCompanies(), now = Date.now();
  await addTasks(cos.map((c) => [`board|${c.key}`, now]));
  return cos.length;
}

/** A search the user made that found nothing: crawl it soon so the next person gets results. Rate-limited and de-duplicated. */
export async function enqueueOnDemand(title: string, location?: string): Promise<boolean> {
  const hash = createHash("sha1").update(`${title.toLowerCase()}|${(location ?? "").toLowerCase()}`).digest("hex").slice(0, 14);
  const now = Date.now();
  if ((await query(`SELECT 1 FROM ondemand WHERE hash = $1 AND done_until > $2`, [hash, now])).rowCount) return false;
  const recent = Number((await query(`SELECT count(*) AS n FROM ondemand WHERE created_at > $1`, [now - HOUR])).rows[0].n);
  if (recent >= config.onDemandPerHour) return false;
  await query(`INSERT INTO ondemand (hash, title, location, created_at, done_until) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (hash) DO UPDATE SET title = EXCLUDED.title, location = EXCLUDED.location, created_at = EXCLUDED.created_at, done_until = EXCLUDED.done_until`, [hash, title, location ?? null, now, now + 6 * HOUR]);
  return (await addTasks([[`ondemand|${hash}`, now]])) === 1;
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
      if (/^error: (404|410)\b/.test(r.status)) { await clearFails(id); return { found: 0, added: 0, status: r.status, nextMs: jitter(30 * DAY) }; } // the board does not exist (any more): not worth a request every few hours, look again next month
      const bad = r.status !== "ok";
      const fails = bad ? await bumpFails(id) : (await clearFails(id), 0);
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
      const q = (await query<{ title: string; location: string | null }>(`SELECT title, location FROM ondemand WHERE hash = $1`, [rest])).rows[0] ?? {} as { title?: string; location?: string | null };
      if (!q.title) return { found: 0, added: 0, status: "gone", nextMs: 365 * DAY };
      const w = q.location ? resolveCity(q.location) : {}; const cc = (w as any).cc ?? resolveCountry(q.location ?? undefined)?.code;
      for (const s of ALL_SOURCES) {
        if (!s.search || (s.id === "web" && !config.webSearch) || (s.countries && (!cc || !s.countries.includes(cc)))) continue;
        try { await runSearch(s, q.title, cc, (w as any).city?.id, acc); } catch { /* one source failing never stops the rest */ }
      }
      // the ondemand row stays: it de-duplicates repeats for 6 hours and counts toward the hourly limit
      return { ...acc, status: "ok", nextMs: 365 * DAY }; // one-shot: parked far in the future, then removed by the worker
    }
    case "discover": {
      const r = await runDiscovery({ cc: rest === "cc", domains: rest === "domains", web: rest === "web" });
      const boards = await syncBoardTasks();
      return { found: boards, added: 0, status: "ok " + JSON.stringify(r).slice(0, 200), nextMs: jitter(config.discoverEveryDays * DAY) };
    }
    case "seed": { const n = await loadSeedFile(); const b = await syncBoardTasks(); return { found: n, added: b, status: "ok", nextMs: 6 * HOUR }; }
    case "sweep": { await query(`DELETE FROM rate_limit WHERE bucket < $1`, [Math.floor(Date.now() / 60_000) - 5]); const n = await sweepExpired(); return { found: 0, added: 0, status: `removed ${n} expired`, nextMs: HOUR }; }
    default: return { found: 0, added: 0, status: "unknown task type", nextMs: 365 * DAY };
  }
}

/** Make tasks of the given kinds due right now (used by `npm run crawl` and POST /agent/crawl/run). */
export const forceDue = forceDueTasks;
