import { COUNTRIES } from "./catalog/countries.js";
import { config } from "./config.js";
import { getCounters, kvGet, ping, query, SCHEMA } from "./db.js";
import { dueCount, queueSize } from "./queue.js";
import { ALL_SOURCES } from "./sources/index.js";

const ATS_NAMES: Record<string, string> = { greenhouse: "Greenhouse boards", lever: "Lever boards", ashby: "Ashby boards", smartrecruiters: "SmartRecruiters boards", recruitee: "Recruitee boards", workable: "Workable boards", bamboohr: "BambooHR boards", breezy: "Breezy boards", workday: "Workday boards", jsonld: "Company career pages (JSON-LD)" };
const started = Date.now();
export const VERSION = "4.0.0";

let cached: { at: number; report: any } | undefined;

/**
 * GET /agent/stats: is the service healthy, is it connected, what does it hold and where did it come from.
 * Every number is read from PostgreSQL (the report is reused for STATS_CACHE_SECONDS because it scans the jobs table).
 */
export async function buildStats() {
  if (cached && config.statsCacheSeconds > 0 && Date.now() - cached.at < config.statsCacheSeconds * 1000) return cached.report;
  const t0 = Date.now();
  let latency = -1, version = "", dbMb = 0;
  try {
    latency = await ping();
    const r = await query<{ v: string; size: string }>(`SELECT current_setting('server_version') AS v, pg_database_size(current_database()) AS size`);
    version = r.rows[0].v; dbMb = Math.round(Number(r.rows[0].size) / 1e5) / 10;
  } catch {
    return { status: "down", service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((Date.now() - started) / 1000), environment: config.env }, connection: { postgres: { ok: false } } };
  }

  const now = Date.now(), day = now - 86_400_000, week = now - 7 * 86_400_000, month = now - 30 * 86_400_000;
  const [totals, srcRows, ccRows, salRows, stateRows, cityRows, hb, queued, due, lastOk, kept, runs] = await Promise.all([
    query(`SELECT count(*) AS total, count(*) FILTER (WHERE ts >= $1) AS d1, count(*) FILTER (WHERE ts >= $2) AS d7, count(*) FILTER (WHERE ts >= $3) AS d30 FROM jobs`, [day, week, month]),
    query<{ src: string; n: string }>(`SELECT src, count(*) AS n FROM jobs GROUP BY src`),
    query<{ c: string; n: string; d1: string }>(`SELECT c, count(*) AS n, count(*) FILTER (WHERE ts >= $1) AS d1 FROM jobs, unnest(ccs) AS c GROUP BY c`, [day]),
    query<{ c: string; cur: string; n: string }>(`SELECT c, sal_cur AS cur, count(*) AS n FROM jobs, unnest(ccs) AS c WHERE sal_cur <> '' GROUP BY c, sal_cur`),
    query<{ c: string; n: string }>(`SELECT split_part(state, ':', 1) AS c, count(DISTINCT state) AS n FROM jobs WHERE state <> '' GROUP BY 1`),
    query<{ c: string; n: string }>(`SELECT split_part(ct, ':', 1) AS c, count(DISTINCT ct) AS n FROM jobs, unnest(city) AS ct GROUP BY 1`),
    kvGet("worker:hb"), queueSize(), dueCount(now), kvGet("crawl:lastok"), getCounters(),
    query<{ data: { task: string; at: string; status: string } }>(`SELECT data FROM runs ORDER BY id DESC LIMIT 200`),
  ]);
  const t = totals.rows[0];
  const lastRun = new Map<string, { at: string; status: string }>();
  for (const { data: e } of runs.rows) { const m = /^feed\|(.+)$/.exec(e.task); if (m && !lastRun.has(m[1])) lastRun.set(m[1], { at: e.at, status: e.status }); }
  const sourceRows = srcRows.rows.map((r) => {
    const s = ALL_SOURCES.find((x) => x.id === r.src);
    return { id: r.src, name: s?.name ?? ATS_NAMES[r.src] ?? r.src, type: s ? s.type : "company-board", jobs: Number(r.n), lastRun: lastRun.get(r.src) ?? null };
  }).sort((a, b) => b.jobs - a.jobs);

  const byCc = new Map(ccRows.rows.map((r) => [r.c, r])), st = new Map(stateRows.rows.map((r) => [r.c, Number(r.n)])), ci = new Map(cityRows.rows.map((r) => [r.c, Number(r.n)]));
  const countries = COUNTRIES.map((c) => {
    const jobs = Number(byCc.get(c.code)?.n ?? 0);
    const withSalary = salRows.rows.filter((r) => r.c === c.code && r.cur === c.currency).reduce((n, r) => n + Number(r.n), 0);
    return { code: c.code, name: c.name, jobs, target: config.targetPerCountry, percentOfTarget: Math.round((jobs / config.targetPerCountry) * 1000) / 10, postedLast24h: Number(byCc.get(c.code)?.d1 ?? 0), withSalary, statesWithJobs: st.get(c.code) ?? 0, statesCatalogued: c.states.length, citiesWithJobs: ci.get(c.code) ?? 0, citiesCatalogued: c.cities.length };
  }).sort((a, b) => b.jobs - a.jobs);

  const hbj = hb ? (JSON.parse(hb) as { at: number; inflight: number }) : null, workerAlive = !!hbj && now - hbj.at < 120_000;
  const rejected: Record<string, number> = {}; let duplicates = 0;
  for (const [key, v] of Object.entries(kept)) { if (key === "duplicates") duplicates = Number(v); else if (key.startsWith("rejected:")) rejected[key.slice(9)] = Number(v); }
  const status = !workerAlive && config.role !== "api" ? "degraded" : "ok";
  const report = {
    status,
    service: { name: "nvoid-jobs-agent", version: VERSION, uptimeSeconds: Math.round((now - started) / 1000), environment: config.env, role: config.role },
    connection: {
      postgres: { ok: true, latencyMs: latency, version, schema: SCHEMA, databaseSizeMb: dbMb },
      worker: { alive: workerAlive, lastHeartbeat: hbj ? new Date(hbj.at).toISOString() : null, tasksRunning: hbj?.inflight ?? 0, tasksQueued: queued, tasksDue: due, lastSuccessfulCrawl: lastOk },
    },
    totals: { jobs: Number(t.total), postedLast24h: Number(t.d1), postedLast7d: Number(t.d7), postedLast30d: Number(t.d30), countriesCovered: countries.filter((c) => c.jobs > 0).length, sources: sourceRows.length, targetPerCountry: config.targetPerCountry },
    countries,
    sources: sourceRows,
    quality: { duplicatesRemoved: duplicates, rejected, rule: `jobs older than ${config.maxAgeDays} days, outside the covered countries, scams and low-quality postings are not stored; jobs no crawl has seen for ${config.expireAfterDays} days are removed` },
    generatedAt: new Date().toISOString(), tookMs: Date.now() - t0,
  };
  cached = { at: Date.now(), report };
  return report;
}
