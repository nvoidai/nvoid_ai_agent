import { createHash, timingSafeEqual } from "node:crypto";
import express from "express";
import { COUNTRIES } from "./catalog/countries.js";
import { config } from "./config.js";
import { getCountry, resolveCity, resolveCountry } from "./geo.js";
import { JOB_TYPES, parseNotice, WORK_MODES } from "./normalize.js";
import { recommend } from "./recommend.js";
import { ping, query } from "./db.js";
import { searchJobs, type SearchParams } from "./search.js";
import { buildStats } from "./stats.js";
import { getDescription, getStored } from "./store.js";
import type { PublicJob, StoredJob } from "./types.js";
import { enqueueOnDemand } from "./worker/tasks.js";

const sha = (s: string) => createHash("sha256").update(s).digest();
const matches = (given: string, keys: string[]) => { const g = sha(given); let ok = false; for (const key of keys) if (timingSafeEqual(g, sha(key))) ok = true; return ok; };
const err = (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });

export const MAX_SIZE = config.maxLimit;
export const CODES = COUNTRIES.map((c) => c.code);

/** The job as the API shows it. */
export function toApiJob(j: Omit<StoredJob, "_i"> | PublicJob) {
  const cc = j.location.countryCode;
  return {
    id: j.id, title: j.title, company: j.company,
    location: { raw: j.location.raw, city: j.location.city, state: j.location.state, country: cc, countryName: cc ? getCountry(cc)?.name ?? null : null },
    remote: j.remote, workMode: j.workMode, jobType: j.employmentType, level: j.level, experience: j.experience, noticePeriodDays: j.noticePeriodDays ?? null,
    salary: j.salary, skills: j.skills, summary: j.summary, postedAt: j.postedAt, firstSeen: j.firstSeen, validThrough: j.validThrough,
    source: { id: j.source.id, name: j.source.name }, url: j.url, applyUrl: j.applyUrl,
  };
}

// ---------------------------------------------------------------- query parsing (parameter names are case-insensitive)
type Q = Record<string, string>;
const lower = (query: Record<string, unknown>): Q => Object.fromEntries(Object.entries(query).map(([key, v]) => [key.toLowerCase(), String(Array.isArray(v) ? v[0] ?? "" : v ?? "").trim()]));
const pick = (q: Q, ...names: string[]) => { for (const n of names) if (q[n] !== undefined && q[n] !== "") return q[n]; return undefined; };
class BadRequest extends Error { constructor(public code: string, msg: string) { super(msg); } }

const UNIT: Record<string, number> = { k: 1e3, m: 1e6, l: 1e5, lpa: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7 };
/** salary = ANNUAL amount in the currency of the country:  "120000-150000"  "120000+"  "-150000"  "120000"(= at least)  "120k-150k"  India also "10-20" (lakh per annum, LPA) */
export function parseSalary(v: string, cc?: string): { min?: number; max?: number } {
  const m = /^\s*(?:(\d+(?:\.\d+)?)\s*([a-z]+)?)?\s*(?:(-|–|to)\s*(?:(\d+(?:\.\d+)?)\s*([a-z]+)?)?)?\s*(\+)?\s*$/i.exec(v);
  if (!m || (m[1] === undefined && m[4] === undefined)) throw new BadRequest("invalid_salary", 'salary must look like "120000-150000", "120000+", "-150000", "120k-150k" (annual, in the currency of the country) or, for India, "10-20" (lakh per annum)');
  const u1 = m[2]?.toLowerCase(), u2 = m[5]?.toLowerCase();
  if ((u1 && !UNIT[u1]) || (u2 && !UNIT[u2])) throw new BadRequest("invalid_salary", `unknown unit "${u1 && !UNIT[u1] ? u1 : u2}": use k, m, l / lpa / lakh, cr`);
  let a = m[1] !== undefined ? Number(m[1]) : undefined, b = m[4] !== undefined ? Number(m[4]) : undefined;
  const hasUnit = !!(u1 || u2), small = [a, b].filter((x) => x !== undefined).every((x) => (x as number) < 1000);
  if (!hasUnit && cc === "IN" && small) { if (a !== undefined) a *= 1e5; if (b !== undefined) b *= 1e5; }          // India: 10-20  =  10-20 LPA
  else { const m1 = u1 ? UNIT[u1] : u2 && b !== undefined && a !== undefined ? UNIT[u2] : 1; if (a !== undefined) a *= m1; if (b !== undefined) b *= u2 ? UNIT[u2] : m1; }
  const hasDash = !!m[3], plus = !!m[6];
  const out: { min?: number; max?: number } = hasDash ? { min: a, max: b } : plus ? { min: a } : { min: a };
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) throw new BadRequest("invalid_salary", "the minimum salary is higher than the maximum");
  return out;
}

export function searchParamsFrom(query: Record<string, unknown>): { params: SearchParams; page0: number; size: number } {
  const q = lower(query);
  const pageRaw = pick(q, "page"), sizeRaw = pick(q, "size", "limit");
  const page0 = pageRaw === undefined ? 0 : Number(pageRaw), size = sizeRaw === undefined ? 50 : Number(sizeRaw);
  if (!Number.isInteger(page0) || page0 < 0 || page0 > 1_000_000) throw new BadRequest("invalid_page", "page must be a whole number from 0 (the first page)");
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIZE) throw new BadRequest("invalid_size", `size must be a whole number from 1 to ${MAX_SIZE}`);
  const countryIn = pick(q, "country");
  const country = countryIn ? resolveCountry(countryIn) : undefined;
  if (countryIn && !country) throw new BadRequest("invalid_country", `country "${countryIn.slice(0, 40)}" is not covered: use one of ${CODES.join(", ")}`);
  const jobTypeIn = pick(q, "jobtype", "type");
  if (jobTypeIn && ![...JOB_TYPES, ...WORK_MODES].includes(jobTypeIn.toLowerCase().replace(/_/g, "-") as never)) throw new BadRequest("invalid_jobType", `jobType must be one of ${[...JOB_TYPES, ...WORK_MODES].join(", ")}`);
  const location = pick(q, "location", "city");
  const salaryIn = pick(q, "salary");
  const cc = country?.code ?? (location ? resolveCity(location).cc ?? resolveCountry(location)?.code : undefined);
  const params: SearchParams = {
    title: pick(q, "jobtitle", "title", "q"), location, country: country?.code, company: pick(q, "companyname", "company"), type: jobTypeIn,
    salary: salaryIn ? parseSalary(salaryIn, cc) : undefined, page: page0 + 1, limit: size,
  };
  return { params, page0, size };
}

/** the preferences of GET /agent/recommend */
export function recommendParamsFrom(query: Record<string, unknown>) {
  const { params, page0, size } = searchParamsFrom(query);
  const q = lower(query);
  if (!params.title && !params.location && !params.country) throw new BadRequest("missing_preferences", "send at least one of jobTitle, location or country");
  const noticeIn = pick(q, "noticeperiod", "notice");
  const noticeDays = noticeIn === undefined ? undefined : parseNotice(noticeIn);
  if (noticeIn !== undefined && noticeDays === null) throw new BadRequest("invalid_noticePeriod", 'noticePeriod must look like "30", "30 days", "2 months" or "immediate"');
  const sinceIn = pick(q, "since");
  let since: number | undefined;
  if (sinceIn !== undefined) { since = /^\d{10,13}$/.test(sinceIn) ? (sinceIn.length === 10 ? Number(sinceIn) * 1000 : Number(sinceIn)) : Date.parse(sinceIn); if (!Number.isFinite(since)) throw new BadRequest("invalid_since", "since must be an ISO date-time (the asOf of your last call) or epoch milliseconds"); }
  return { prefs: { title: params.title, location: params.location, country: params.country, type: params.type, salary: params.salary, noticeDays: noticeDays ?? undefined, since }, page0, size };
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.use((_req, res, next) => { res.setHeader("x-content-type-options", "nosniff"); next(); });

  // unauthenticated, reveals nothing: for load balancers and uptime checks (the real health report is GET /agent/stats)
  app.get("/health", async (_req, res) => { try { await ping(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } });

  app.use((req, res, next) => {
    if (config.corsOrigin) {
      res.setHeader("access-control-allow-origin", config.corsOrigin); res.setHeader("access-control-allow-headers", "x-api-key, authorization"); res.setHeader("access-control-allow-methods", "GET, OPTIONS");
      if (req.method === "OPTIONS") return void res.status(204).end();
    }
    next();
  });

  // ---- auth + rate limit (shared across API instances through PostgreSQL). Send the key as  x-api-key: <key>  or  Authorization: Bearer <key>
  app.use(async (req, res, next) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1];
    const given = req.header("x-api-key") ?? bearer ?? (config.allowQueryKey ? String(req.query.key ?? "") : "");
    const all = [...config.apiKeys, ...config.adminKeys];
    if (all.length || config.env === "production") {
      if (!given || !matches(given, all)) return err(res, 401, "unauthorized", "missing or wrong API key: send it as the x-api-key header");
    }
    try {
      const id = given ? sha(given).toString("hex").slice(0, 12) : req.ip ?? "anon";
      const n = Number((await query(`INSERT INTO rate_limit (id, bucket, n) VALUES ($1, $2, 1) ON CONFLICT (id, bucket) DO UPDATE SET n = rate_limit.n + 1 RETURNING n`, [id, Math.floor(Date.now() / 60_000)])).rows[0].n);
      res.setHeader("x-ratelimit-limit", String(config.ratePerMinute)); res.setHeader("x-ratelimit-remaining", String(Math.max(0, config.ratePerMinute - n)));
      if (n > config.ratePerMinute) return err(res, 429, "rate_limited", "too many requests, slow down");
    } catch { /* database hiccup: the request itself will report it */ }
    next();
  });

  // ================================================================ THE API: four endpoints
  //  GET /agent/crawl                  search jobs (page=0, size=50 by default)
  //  GET /agent/crwal                  the same (legacy spelling kept for old clients)
  //  GET /agent/crawl/jobs/{id}        one job with its full text
  //  GET /agent/stats                  health, connections, what is stored and where it came from
  const crawl: express.RequestHandler = async (req, res) => {
    const t0 = Date.now();
    try {
      const { params, page0, size } = searchParamsFrom(req.query as Record<string, unknown>);
      const out = await searchJobs(params);
      let crawlQueued: boolean | undefined;
      if (out.total === 0 && page0 === 0 && out.query.title) crawlQueued = await enqueueOnDemand(out.query.title, out.query.location ?? undefined).catch(() => false); // nothing yet: fetch it for next time
      res.setHeader("cache-control", "private, max-age=30");
      res.json({
        page: page0, size, total: out.total, totalPages: out.totalPages, hasNext: out.hasNext, hasPrev: out.hasPrev,
        jobs: out.jobs.map(toApiJob),
        meta: { query: out.query, notes: out.meta.notes, ...(crawlQueued !== undefined ? { crawlQueued } : {}), tookMs: Date.now() - t0 },
      });
    } catch (e) {
      if (e instanceof BadRequest) return err(res, 400, e.code, e.message);
      console.error("search failed:", e); err(res, 500, "search_failed", "the search failed; try again");
    }
  };
  app.get(["/agent/crawl", "/agent/crwal"], crawl);

  app.get("/agent/crawl/jobs/:id", async (req, res) => {
    try {
      if (!/^[a-f0-9]{16}$/.test(req.params.id)) return err(res, 400, "invalid_id", "a job id is 16 lowercase hex characters");
      const j = await getStored(req.params.id);
      if (!j) return err(res, 404, "not_found", "no such job: it may have been closed or removed");
      const { _i, ...pub } = j;
      res.setHeader("cache-control", "private, max-age=60");
      res.json({ ...toApiJob(pub), description: await getDescription(j.id), quality: j.quality });
    } catch (e) { console.error("job failed:", e); err(res, 500, "job_failed", "could not read the job; try again"); }
  });

  app.get("/agent/stats", async (_req, res) => {
    try { const s = await buildStats(); res.status(s.status === "down" ? 503 : 200).json(s); } catch (e) { console.error("stats failed:", e); err(res, 500, "stats_failed", "could not build the report"); }
  });

  // GET /agent/recommend: the jobs that fit what the person wants (title, location, salary, job type, notice period), best fit first.
  // Always live: a job we found a minute ago is in it. Send since=<asOf of your last call> to get only what is NEW since then.
  app.get("/agent/recommend", async (req, res) => {
    const t0 = Date.now(), asOf = new Date().toISOString(); // taken BEFORE reading, so a job added while we read is still "new" on the next call
    try {
      const { prefs, page0, size } = recommendParamsFrom(req.query as Record<string, unknown>);
      const r = await recommend(prefs);
      const total = r.items.length, items = r.items.slice(page0 * size, page0 * size + size);
      res.setHeader("cache-control", "no-store");
      res.json({
        asOf, page: page0, size, total, totalPages: Math.ceil(total / size), hasNext: (page0 + 1) * size < total, hasPrev: page0 > 0,
        newSinceLastCall: prefs.since !== undefined ? total : null,
        jobs: items.map(({ job, fit }) => ({ ...toApiJob(job), match: fit })),
        meta: { preferences: { jobTitle: prefs.title ?? null, location: prefs.location ?? null, country: prefs.country ?? null, jobType: prefs.type ?? null, salary: prefs.salary ?? null, noticePeriodDays: prefs.noticeDays ?? null, since: prefs.since !== undefined ? new Date(prefs.since).toISOString() : null }, candidates: r.candidates, truncated: r.truncated, excluded: r.excluded, notes: r.notes, tookMs: Date.now() - t0 },
      });
    } catch (e) {
      if (e instanceof BadRequest) return err(res, 400, e.code, e.message);
      console.error("recommend failed:", e); err(res, 500, "recommend_failed", "the recommendation failed; try again");
    }
  });

  app.use((_req, res) => err(res, 404, "not_found", "unknown endpoint: this API has GET /agent/crawl, /agent/crwal, /agent/crawl/jobs/{id}, /agent/recommend and /agent/stats"));
  app.use((e: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { console.error("unhandled:", e); err(res, 500, "internal_error", "internal error"); });
  return app;
}
