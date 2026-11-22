import { createHash, timingSafeEqual } from "node:crypto";
import express from "express";
import { CATEGORIES, TITLES, cityList, combos, countryList } from "./catalog/index.js";
import { SKILLS } from "./catalog/skills.js";
import { config } from "./config.js";
import { resolveCountry } from "./geo.js";
import { k, redis } from "./redis.js";
import { searchJobs, type SearchParams } from "./search.js";
import { pathFor, sitemapFile, sitemapIndex } from "./sitemap.js";
import { matchJobs } from "./match.js";
import { getStored, indexStats } from "./store.js";
import { foldText } from "./titles.js";
import { enqueueOnDemand, forceDue, SCHED } from "./worker/tasks.js";

const sha = (s: string) => createHash("sha256").update(s).digest();
const matches = (given: string, keys: string[]) => { const g = sha(given); let ok = false; for (const key of keys) if (timingSafeEqual(g, sha(key))) ok = true; return ok; };
const first = (v: unknown): string => String(Array.isArray(v) ? v[0] ?? "" : v ?? "");
const int = (v: unknown, d: number, min: number, max: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const err = (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });

function paramsFrom(q: Record<string, unknown>): SearchParams {
  const skills = [q.skill, q.skills].flatMap((v) => (Array.isArray(v) ? v : [v])).flatMap((v) => String(v ?? "").split(",")).map((s) => s.trim()).filter(Boolean).slice(0, 6);
  const r = first(q.remote).toLowerCase();
  const remote = r === "true" || r === "include" ? "include" : r === "only" ? "only" : r === "false" || r === "exclude" ? "exclude" : undefined;
  return {
    title: first(q.jobtitle ?? q.jobTitle ?? q.title ?? q.q), location: first(q.location ?? q.city) || undefined, country: first(q.country) || undefined,
    skills, company: first(q.company) || undefined, source: first(q.source) || undefined, remote,
    postedDays: q.posted ? int(q.posted, 0, 1, 365) : undefined, page: int(q.page, 1, 1, 100_000), limit: int(q.limit ?? q.size, 20, 1, config.maxLimit),
  };
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy) app.set("trust proxy", /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);
  app.use((_req, res, next) => { res.setHeader("x-content-type-options", "nosniff"); next(); });

  // unauthenticated, reveals nothing: for load balancers and uptime checks
  app.get("/health", async (_req, res) => { try { await redis.ping(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } });

  app.use((req, res, next) => {
    if (config.corsOrigin) {
      res.setHeader("access-control-allow-origin", config.corsOrigin); res.setHeader("access-control-allow-headers", "x-api-key, authorization, content-type"); res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      if (req.method === "OPTIONS") return void res.status(204).end();
    }
    next();
  });

  // ---- auth + rate limit (shared across API instances through Redis)
  app.use(async (req, res, next) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1];
    const given = req.header("x-api-key") ?? bearer ?? (config.allowQueryKey ? first(req.query.key) : "");
    const all = [...config.apiKeys, ...config.adminKeys];
    if (all.length || config.env === "production") {
      if (!given || !matches(given, all)) return err(res, 401, "unauthorized", "missing or wrong API key: send it as the x-api-key header");
    }
    (req as any).isAdmin = !!given && config.adminKeys.length > 0 && matches(given, config.adminKeys);
    try {
      const id = given ? sha(given).toString("hex").slice(0, 12) : req.ip ?? "anon";
      const bucket = k("rl", id, String(Math.floor(Date.now() / 60_000)));
      const n = await redis.incr(bucket); if (n === 1) await redis.expire(bucket, 70);
      res.setHeader("x-ratelimit-limit", String(config.ratePerMinute)); res.setHeader("x-ratelimit-remaining", String(Math.max(0, config.ratePerMinute - n)));
      if (n > config.ratePerMinute) return err(res, 429, "rate_limited", "too many requests, slow down");
    } catch { /* redis hiccup: the request itself will report it */ }
    next();
  });

  // ---------------- THE API:  /agent/crawl   (/agent/crwal is accepted too) ----------------
  //   /agent/crawl                                          -> every job, newest first, paginated
  //   /agent/crawl?jobtitle=java developer&location=noida   -> filtered
  const crawl: express.RequestHandler = async (req, res) => {
    try {
      const p = paramsFrom(req.query as Record<string, unknown>);
      const out: any = await searchJobs(p);
      if (out.total === 0 && out.query.title && p.page === 1) out.meta.crawlQueued = await enqueueOnDemand(out.query.title, out.query.location ?? undefined).catch(() => false);
      res.setHeader("cache-control", "private, max-age=30");
      res.json(out);
    } catch (e: any) { err(res, 500, "search_failed", String(e.message ?? e)); }
  };
  app.get(["/agent/crawl", "/agent/crwal"], crawl);
  app.get("/agent/jobs/:id", async (req, res) => { const j = await getStored(req.params.id); if (!j) return err(res, 404, "not_found", "no such job (it may have been closed)"); const { _i, ...pub } = j; res.json(pub); });

  app.get("/agent/sitemap", async (req, res) => {
    const size = int(req.query.size, 1000, 1, 5000), page = int(req.query.page, 1, 1, 1000);
    const [total, ids] = await Promise.all([redis.zcard(k("z", "all")), redis.zrevrange(k("z", "all"), (page - 1) * size, page * size - 1)]);
    const raw = ids.length ? await redis.mget(ids.map((id) => k("job", id))) : [];
    const jobs = raw.flatMap((r) => { if (!r) return []; const j = JSON.parse(r); return [{ id: j.id, title: j.title, company: j.company, city: j.location.city, postedAt: j.postedAt ?? j.firstSeen }]; });
    res.json({ total, page, size, jobs });
  });
  app.get("/agent/stats", async (_req, res) => res.json(await indexStats()));
  app.get("/agent/skills", async (req, res) => {
    const counts = req.query.counts !== "false";
    let n: number[] = [];
    if (counts) { const p = redis.pipeline(); SKILLS.forEach((s) => p.zcard(k("z", "skill", s.slug))); n = (await p.exec())!.map((r) => Number(r[1])); }
    const q = req.query.q ? foldText(first(req.query.q)) : "";
    res.json({ total: SKILLS.length, skills: SKILLS.map((s, i) => ({ skill: s.name, slug: s.slug, category: s.category, ...(counts ? { jobs: n[i] } : {}) })).filter((s) => !q || foldText(s.skill).includes(q)) });
  });
  app.get("/agent/locations", async (req, res) => {
    const c = resolveCountry(first(req.query.country) || "IN"); const cities = c && cityList(c.code);
    if (!c || !cities) return err(res, 404, "unknown_country", "see /v1/catalog/countries");
    const p = redis.pipeline(); cities.forEach((x) => p.zcard(k("z", "city", `${c.code}:${x.name.toLowerCase()}`)));
    const n = (await p.exec())!.map((r) => Number(r[1]));
    res.json({ country: { code: c.code, name: c.name }, cities: cities.map((x, i) => ({ ...x, jobs: n[i] })).sort((a, b) => b.jobs - a.jobs) });
  });

  // ---------------- for AI agents: profile in, best-matching jobs out (retrieval for RAG) ----------------
  //   POST /agent/match  {"text":"<resume/profile>", "skills":["java"], "titles":["backend developer"], "location":"noida", "limit":10, "context":true}
  const toList = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 30);
  const match: express.RequestHandler = async (req, res) => {
    const b = req.method === "POST" ? req.body ?? {} : req.query;
    try {
      res.json(await matchJobs({ text: first(b.text) || undefined, skills: toList(b.skills ?? b.skill), titles: toList(b.titles ?? b.title), location: first(b.location) || undefined, country: first(b.country) || undefined,
        remote: (["include", "only", "exclude"].includes(first(b.remote)) ? first(b.remote) : first(b.remote) === "true" ? "include" : undefined) as SearchParams["remote"], limit: int(b.limit, 10, 1, 50), context: b.context === true || first(b.context) === "true" }));
    } catch (e: any) { err(res, 400, "bad_profile", String(e.message ?? e)); }
  };
  app.post("/agent/match", express.json({ limit: "200kb" }), match);
  app.get("/agent/match", match);

  // ---------------- crawler control ----------------
  app.get("/agent/crawl/status", async (_req, res) => {
    const now = Date.now();
    const [queued, due, runs, lastOk, companies] = await Promise.all([redis.zcard(SCHED()), redis.zcount(SCHED(), "-inf", now), redis.lrange(k("runs"), 0, 19), redis.get(k("crawl", "lastok")), redis.hlen(k("co"))]);
    res.json({ lastSuccessfulCrawl: lastOk, companyBoards: companies, queue: { tasks: queued, dueNow: due }, recentRuns: runs.map((r) => JSON.parse(r)), index: await indexStats() });
  });
  // POST /agent/crawl/run  {"kinds":["board","feed","skill","discover"]}   needs an ADMIN key
  app.post("/agent/crawl/run", express.json({ limit: "10kb" }), async (req, res) => {
    if (!(req as any).isAdmin) return err(res, 403, "forbidden", "this needs an admin key (ADMIN_API_KEY)");
    const kinds = Array.isArray(req.body?.kinds) ? req.body.kinds.map(String) : ["board", "feed"];
    res.json({ queued: await forceDue(kinds.filter((x: string) => ["board", "feed", "skill", "discover", "seed", "sweep"].includes(x))), kinds });
  });

  // ---------------- compatibility: the older /v1/jobs and catalog/sitemap endpoints ----------------
  const v1 = (req: express.Request, res: express.Response, q: Record<string, unknown>) => crawl({ ...req, query: q } as any, res, () => {});
  app.get("/v1/jobs", (req, res) => v1(req, res, req.query));
  app.get("/v1/jobs/:country/:city/:title", (req, res) => v1(req, res, { ...req.query, country: req.params.country, location: /^(all|any|-)$/i.test(req.params.city) ? "" : req.params.city, jobtitle: req.params.title.replace(/-/g, " ") }));
  app.get("/v1/catalog/countries", (_req, res) => res.json({ total: countryList().length, countries: countryList() }));
  app.get("/v1/catalog/countries/:cc/cities", (req, res) => { const c = resolveCountry(req.params.cc); const cities = c && cityList(c.code); return cities ? res.json({ country: { code: c!.code, name: c!.name }, total: cities.length, cities }) : err(res, 404, "unknown_country", "see /v1/catalog/countries"); });
  app.get("/v1/catalog/categories", (_req, res) => res.json({ categories: CATEGORIES.map((c) => ({ id: c.id, name: c.name, titles: c.titles.split(";").length })) }));
  app.get("/v1/catalog/titles", (req, res) => {
    const cat = first(req.query.category), q = req.query.q ? foldText(first(req.query.q)) : "";
    const list = TITLES.filter((t) => (!cat || t.category === cat) && (!q || foldText(t.name).includes(q)));
    const limit = int(req.query.limit, 100, 1, 500), page = int(req.query.page, 1, 1, 10_000);
    res.json({ total: list.length, page, limit, titles: list.slice((page - 1) * limit, page * limit).map((t) => ({ title: t.name, slug: t.slug, category: t.category, categoryName: t.categoryName })) });
  });
  app.get("/v1/catalog/combos", (req, res) => {
    const c = resolveCountry(first(req.query.country));
    if (!c) return err(res, 400, "country_required", "pass ?country=IN");
    const all = combos(c.code, req.query.includeMinor === "true"), limit = int(req.query.limit, 1000, 1, 5000), page = int(req.query.page, 1, 1, 100_000);
    const tpl = first(req.query.template) || config.seoPathTemplate;
    res.json({ country: c.code, total: all.length, page, limit, items: all.slice((page - 1) * limit, page * limit).map((x) => ({ ...x, path: pathFor(/^\/[\w\-{}/.]*$/.test(tpl) ? tpl : config.seoPathTemplate, x) })) });
  });
  const xml = (res: express.Response, body: string | null) => (body ? res.type("application/xml").send(body) : err(res, 404, "not_found", "no such sitemap"));
  app.get("/sitemap-index.xml", (req, res) => xml(res, sitemapIndex({ base: first(req.query.base) || undefined, countries: req.query.countries ? first(req.query.countries).toUpperCase().split(",") : undefined })));
  app.get("/sitemaps/:file", (req, res) => { const m = req.params.file.match(/^([A-Z]{2})-(\d+)\.xml$/); xml(res, m ? sitemapFile(m[1], Number(m[2]), { base: first(req.query.base) || undefined, template: first(req.query.template) || undefined }) : null); });

  app.use((_req, res) => err(res, 404, "not_found", "unknown endpoint"));
  app.use((e: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => err(res, 500, "internal_error", "something went wrong"));
  return app;
}
