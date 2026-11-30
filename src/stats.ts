import { COUNTRIES } from "./catalog/countries.js";
import { config } from "./config.js";
import { SCHED } from "./worker/tasks.js";
import { k, redis } from "./redis.js";
import { ALL_SOURCES } from "./sources/index.js";

const ATS_NAMES: Record<string, string> = { greenhouse: "Greenhouse boards", lever: "Lever boards", ashby: "Ashby boards", smartrecruiters: "SmartRecruiters boards", recruitee: "Recruitee boards", workable: "Workable boards", bamboohr: "BambooHR boards", breezy: "Breezy boards", workday: "Workday boards", jsonld: "Company career pages (JSON-LD)" };
const started = Date.now();
export const VERSION = "3.0.0";

async function interCard(a: string, b: string): Promise<number> {
  try { return Number(await redis.call("ZINTERCARD", 2, a, b)); } catch { const t = k("qc", "ic", String(Math.random()).slice(2)); const n = await redis.zinterstore(t, 2, a, b); await redis.del(t); return n; }
}

/**
 * GET /agent/stats: is the service healthy, is it connected, what does it hold and where did it come from.
 * Every number is read live from Redis, nothing is cached or estimated.
 */
export async function buildStats() {
  const t0 = Date.now();
  let redisOk = true, latency = -1, version = "", memUsed = 0, memMax = 0;
  try {
    const s = Date.now(); await redis.ping(); latency = Date.now() - s;
    const [srv, mem] = await Promise.all([redis.info("server"), redis.info("memory")]);
    version = /redis_version:(\S+)/.exec(srv)?.[1] ?? ""; memUsed = Number(/used_memory:(\d+)/.exec(mem)?.[1] ?? 0); memMax = Number(/maxmemory:(\d+)/.exec(mem)?.[1] ?? 0);
  } catch { redisOk = false; }
  if (!redisOk) return { status: "down", service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((Date.now() - started) / 1000), environment: config.env }, connection: { redis: { ok: false } } };

  const now = Date.now(), day = now - 86_400_000, week = now - 7 * 86_400_000, month = now - 30 * 86_400_000;
  const [total, d1, d7, d30, hb, queued, due, lastOk, sources, kept, runsRaw] = await Promise.all([
    redis.zcard(k("z", "all")), redis.zcount(k("z", "all"), day, "+inf"), redis.zcount(k("z", "all"), week, "+inf"), redis.zcount(k("z", "all"), month, "+inf"),
    redis.get(k("worker", "hb")), redis.zcard(SCHED()), redis.zcount(SCHED(), "-inf", now), redis.get(k("crawl", "lastok")),
    redis.smembers(k("meta", "sources")), redis.hgetall(k("stat")), redis.lrange(k("runs"), 0, 199),
  ]);
  // sources and their counts
  const pc = redis.pipeline(); sources.forEach((s) => pc.zcard(k("z", "src", s)));
  const counts = (await pc.exec())!.map((r) => Number(r[1]));
  const lastRun = new Map<string, { at: string; status: string }>();
  for (const r of runsRaw) { try { const e = JSON.parse(r) as { task: string; at: string; status: string }; const m = /^feed\|(.+)$/.exec(e.task); if (m && !lastRun.has(m[1])) lastRun.set(m[1], { at: e.at, status: e.status }); } catch { /* skip */ } }
  const sourceRows = sources.map((id, i) => {
    const s = ALL_SOURCES.find((x) => x.id === id);
    return { id, name: s?.name ?? ATS_NAMES[id] ?? id, type: s ? s.type : "company-board", jobs: counts[i], lastRun: lastRun.get(id) ?? null };
  }).sort((a, b) => b.jobs - a.jobs);

  // countries: the 10 covered, each with its depth and progress against the target
  const cp = redis.pipeline();
  for (const c of COUNTRIES) { cp.zcard(k("z", "cc", c.code)); cp.zcount(k("z", "cc", c.code), day, "+inf"); cp.scard(k("meta", "states", c.code)); cp.scard(k("meta", "cities", c.code)); }
  const cr = (await cp.exec())!.map((r) => Number(r[1]));
  const withSalary = await Promise.all(COUNTRIES.map((c) => interCard(k("z", "cc", c.code), k("z", "smax", c.currency))));
  const countries = COUNTRIES.map((c, i) => {
    const jobs = cr[i * 4];
    return { code: c.code, name: c.name, jobs, target: config.targetPerCountry, percentOfTarget: Math.round((jobs / config.targetPerCountry) * 1000) / 10, postedLast24h: cr[i * 4 + 1], withSalary: withSalary[i], statesWithJobs: cr[i * 4 + 2], statesCatalogued: c.states.length, citiesWithJobs: cr[i * 4 + 3], citiesCatalogued: c.cities.length };
  }).sort((a, b) => b.jobs - a.jobs);

  const hbj = hb ? (JSON.parse(hb) as { at: number; inflight: number }) : null, workerAlive = !!hbj && now - hbj.at < 120_000;
  const rejected: Record<string, number> = {}; let duplicates = 0;
  for (const [key, v] of Object.entries(kept)) { if (key === "duplicates") duplicates = Number(v); else if (key.startsWith("rejected:")) rejected[key.slice(9)] = Number(v); }
  const status = !workerAlive && config.role !== "api" ? "degraded" : "ok";
  return {
    status,
    service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((now - started) / 1000), environment: config.env, role: config.role },
    connection: {
      redis: { ok: true, latencyMs: latency, version, memoryUsedMb: Math.round(memUsed / 1e5) / 10, memoryLimitMb: memMax ? Math.round(memMax / 1e5) / 10 : null },
      worker: { alive: workerAlive, lastHeartbeat: hbj ? new Date(hbj.at).toISOString() : null, tasksRunning: hbj?.inflight ?? 0, tasksQueued: queued, tasksDue: due, lastSuccessfulCrawl: lastOk },
    },
    totals: { jobs: total, postedLast24h: d1, postedLast7d: d7, postedLast30d: d30, countriesCovered: countries.filter((c) => c.jobs > 0).length, sources: sourceRows.length, targetPerCountry: config.targetPerCountry },
    countries,
    sources: sourceRows,
    quality: { duplicatesRemoved: duplicates, rejected, rule: `jobs older than ${config.maxAgeDays} days, outside the covered countries, scams and low-quality postings are not stored; jobs no crawl has seen for ${config.expireAfterDays} days are removed` },
    generatedAt: new Date().toISOString(), tookMs: Date.now() - t0,
  };
}
