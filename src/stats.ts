import { COUNTRIES } from "./catalog/countries.js";
import { config } from "./config.js";
import { SCHED } from "./worker/tasks.js";
import { k, redis } from "./redis.js";
import { ALL_SOURCES } from "./sources/index.js";
import { getPostgresStats, isPostgresPrimary } from "./postgres.js";

const ATS_NAMES: Record<string, string> = { greenhouse: "Greenhouse boards", lever: "Lever boards", ashby: "Ashby boards", smartrecruiters: "SmartRecruiters boards", recruitee: "Recruitee boards", workable: "Workable boards", bamboohr: "BambooHR boards", breezy: "Breezy boards", workday: "Workday boards", jsonld: "Company career pages (JSON-LD)" };
const started = Date.now();
export const VERSION = "3.1.0";

async function interCard(a: string, b: string): Promise<number> {
  try { return Number(await redis.call("ZINTERCARD", 2, a, b)); } catch { const t = k("qc", "ic", String(Math.random()).slice(2)); const n = await redis.zinterstore(t, 2, a, b); await redis.del(t); return n; }
}

/** Job totals come from PostgreSQL after cutover. Redis remains the control plane for queue/worker health. */
export async function buildStats() {
  const t0 = Date.now();
  let redisOk = true, latency = -1, version = "", memUsed = 0, memMax = 0;
  try {
    const s = Date.now(); await redis.ping(); latency = Date.now() - s;
    const [srv, mem] = await Promise.all([redis.info("server"), redis.info("memory")]);
    version = /redis_version:(\S+)/.exec(srv)?.[1] ?? "";
    memUsed = Number(/used_memory:(\d+)/.exec(mem)?.[1] ?? 0);
    memMax = Number(/maxmemory:(\d+)/.exec(mem)?.[1] ?? 0);
  } catch { redisOk = false; }
  if (!redisOk) return { status: "down", service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((Date.now() - started) / 1000), environment: config.env }, connection: { redis: { ok: false } } };

  const now = Date.now();
  const [hb, queued, due, lastOk, kept, runsRaw] = await Promise.all([
    redis.get(k("worker", "hb")), redis.zcard(SCHED()), redis.zcount(SCHED(), "-inf", now),
    redis.get(k("crawl", "lastok")), redis.hgetall(k("stat")), redis.lrange(k("runs"), 0, 199),
  ]);
  const pg = isPostgresPrimary() ? await getPostgresStats() : null;
  const redisSources = pg ? [] : await redis.smembers(k("meta", "sources"));
  const sourceIds = pg ? pg.sources.map((s: any) => s.id) : redisSources;
  const counts = pg ? pg.sources.map((s: any) => Number(s.jobs)) : await Promise.all(redisSources.map(s => redis.zcard(k("z", "src", s))));
  const lastRun = new Map<string, { at: string; status: string }>();
  for (const r of runsRaw) {
    try { const e = JSON.parse(r) as { task: string; at: string; status: string }; const m = /^feed\|(.+)$/.exec(e.task); if (m && !lastRun.has(m[1])) lastRun.set(m[1], { at: e.at, status: e.status }); }
    catch { /* skip */ }
  }
  const sourceRows = sourceIds.map((id: string, i: number) => {
    const source = ALL_SOURCES.find(x => x.id === id);
    return { id, name: source?.name ?? ATS_NAMES[id] ?? id, type: source ? source.type : "company-board", jobs: counts[i], lastRun: lastRun.get(id) ?? null };
  }).sort((a: any, b: any) => b.jobs - a.jobs);

  const pgCountries = new Map<string, any>();
  for (const country of pg?.countries ?? []) pgCountries.set((country as any).code ?? "", country);
  let redisCountryCounts: number[] = [];
  let withSalary: number[] = [];
  let countryMeta: number[] = [];
  if (!pg) {
    const cp = redis.pipeline();
    for (const c of COUNTRIES) { cp.zcard(k("z", "cc", c.code)); cp.zcount(k("z", "cc", c.code), now - 86_400_000, "+inf"); cp.scard(k("meta", "states", c.code)); cp.scard(k("meta", "cities", c.code)); }
    const cr = (await cp.exec())!.map(r => Number(r[1]));
    redisCountryCounts = cr.filter((_v,i) => i % 4 === 0);
    countryMeta = cr;
    withSalary = await Promise.all(COUNTRIES.map(c => interCard(k("z", "cc", c.code), k("z", "smax", c.currency))));
  }
  const countries = COUNTRIES.map(c => {
    const row = pgCountries.get(c.code);
    const index = COUNTRIES.findIndex(x => x.code === c.code);
    const jobs = pg ? Number(row?.jobs ?? 0) : Number(countryMeta[index * 4] ?? 0);
    const postedLast24h = pg ? Number(row?.d1 ?? 0) : Number(countryMeta[index * 4 + 1] ?? 0);
    const statesWithJobs = pg ? Number(row?.states ?? 0) : Number(countryMeta[index * 4 + 2] ?? 0);
    const citiesWithJobs = pg ? Number(row?.cities ?? 0) : Number(countryMeta[index * 4 + 3] ?? 0);
    const salaryCount = pg ? Number(row?.with_salary ?? 0) : Number(withSalary[index] ?? 0);
    return { code: c.code, name: c.name, jobs, target: config.targetPerCountry, percentOfTarget: Math.round((jobs / config.targetPerCountry) * 1000) / 10, postedLast24h, withSalary: salaryCount, statesWithJobs, statesCatalogued: c.states.length, citiesWithJobs, citiesCatalogued: c.cities.length };
  }).sort((a,b) => b.jobs - a.jobs);

  const hbj = hb ? (JSON.parse(hb) as { at: number; inflight: number }) : null;
  const workerAlive = !!hbj && now - hbj.at < 120_000;
  const rejected: Record<string, number> = {}; let duplicates = 0;
  for (const [key, value] of Object.entries(kept)) { if (key === "duplicates") duplicates = Number(value); else if (key.startsWith("rejected:")) rejected[key.slice(9)] = Number(value); }
  const status = !workerAlive && config.role !== "api" ? "degraded" : "ok";
  const jobs = pg ? Number(pg.totals.jobs) : await redis.zcard(k("z", "all"));
  const postedLast24h = pg ? Number(pg.totals.d1) : await redis.zcount(k("z", "all"), now - 86_400_000, "+inf");
  const postedLast7d = pg ? Number(pg.totals.d7) : await redis.zcount(k("z", "all"), now - 7 * 86_400_000, "+inf");
  const postedLast30d = pg ? Number(pg.totals.d30) : await redis.zcount(k("z", "all"), now - 30 * 86_400_000, "+inf");

  return {
    status,
    service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((now - started) / 1000), environment: config.env, role: config.role },
    connection: {
      redis: { ok: true, latencyMs: latency, version, memoryUsedMb: Math.round(memUsed / 1e5) / 10, memoryLimitMb: memMax ? Math.round(memMax / 1e5) / 10 : null },
      ...(pg ? { postgres: { ok: true, database: "career", schema: "monalisa", table: "agent_jobs" } } : {}),
      worker: { alive: workerAlive, lastHeartbeat: hbj ? new Date(hbj.at).toISOString() : null, tasksRunning: hbj?.inflight ?? 0, tasksQueued: queued, tasksDue: due, lastSuccessfulCrawl: lastOk },
    },
    totals: { jobs, postedLast24h, postedLast7d, postedLast30d, countriesCovered: countries.filter(c => c.jobs > 0).length, sources: sourceRows.length, targetPerCountry: config.targetPerCountry },
    countries, sources: sourceRows,
    quality: { duplicatesRemoved: duplicates, rejected, rule: `jobs older than ${config.maxAgeDays} days, outside the covered countries, scams and low-quality postings are not stored; jobs no crawl has seen for ${config.expireAfterDays} days are removed` },
    generatedAt: new Date().toISOString(), tookMs: Date.now() - t0,
  };
}
