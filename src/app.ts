import express from "express";
import { cityList, combos, countryList, CATEGORIES, TITLES } from "./catalog/index.js";
import { config } from "./config.js";
import { poolSize } from "./db.js";
import { resolveCountry } from "./geo.js";
import { cacheStats, findJobs, type JobsRequest } from "./query.js";
import { ALL_SOURCES, selectSources } from "./sources/index.js";
import { foldText } from "./titles.js";
import { pathFor, sitemapFile, sitemapIndex } from "./sitemap.js";
import { slugify } from "./titles.js";

const hits = new Map<string, number[]>();
const rateOk = (ip: string) => { const now = Date.now(), l = (hits.get(ip) ?? []).filter((t) => now - t < 60_000); if (l.length >= config.ratePerMinute) { hits.set(ip, l); return false; } l.push(now); hits.set(ip, l); return true; };
const int = (v: unknown, d: number, min: number, max: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const err = (res: express.Response, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });

function jobsRequest(q: Record<string, unknown>): JobsRequest {
  return { title: String(q.title ?? ""), country: q.country ? String(q.country) : undefined, city: q.city ? String(q.city) : undefined,
    page: int(q.page, 1, 1, 10_000), limit: int(q.limit, 20, 1, 50), includeRemote: q.remote !== "false", sort: q.sort === "date" ? "date" : "relevance", jsonld: q.jsonld === "true" };
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.get("/health", (_req, res) => res.json({ ok: true, sources: ALL_SOURCES.map((s) => s.id), cache: cacheStats(), boardJobsInMemory: poolSize(), storage: "none (memory only)" }));

  app.use((req, res, next) => {
    if (config.corsOrigin) { res.setHeader("access-control-allow-origin", config.corsOrigin); res.setHeader("access-control-allow-headers", "x-api-key"); }
    if (config.apiKey && req.header("x-api-key") !== config.apiKey && req.query.key !== config.apiKey) return err(res, 401, "unauthorized", "missing or wrong x-api-key");
    next();
  });

  // ---------------- jobs ----------------
  const jobs = async (req: express.Request, res: express.Response, q: Record<string, unknown>) => {
    if (!rateOk(String(req.ip))) return err(res, 429, "rate_limited", "too many requests, slow down");
    if (!String(q.title ?? "").trim()) return err(res, 400, "title_required", "pass ?title=nodejs developer (and optionally country and city)");
    try {
      res.setHeader("cache-control", "public, max-age=60, stale-while-revalidate=300");
      res.json(await findJobs(jobsRequest(q)));
    } catch (e: any) { err(res, e.status ?? 500, "search_failed", String(e.message ?? e)); }
  };
  app.get("/v1/jobs", (req, res) => jobs(req, res, req.query));
  // SEO-friendly path: /v1/jobs/india/noida/nodejs-developer   (use "all" for no city)
  app.get("/v1/jobs/:country/:city/:title", (req, res) => jobs(req, res, { ...req.query, country: req.params.country, city: /^(all|any|-)$/i.test(req.params.city) ? undefined : req.params.city, title: req.params.title }));

  // ---------------- catalog ----------------
  app.get("/v1/catalog/countries", (_req, res) => res.json({ total: countryList().length, countries: countryList() }));
  app.get("/v1/catalog/countries/:cc/cities", (req, res) => {
    const c = resolveCountry(req.params.cc);
    const cities = c && cityList(c.code);
    return cities ? res.json({ country: { code: c!.code, name: c!.name }, total: cities.length, cities }) : err(res, 404, "unknown_country", "see /v1/catalog/countries");
  });
  app.get("/v1/catalog/categories", (_req, res) => res.json({ categories: CATEGORIES.map((c) => ({ id: c.id, name: c.name, titles: c.titles.split(";").length })) }));
  app.get("/v1/catalog/titles", (req, res) => {
    const cat = req.query.category ? String(req.query.category) : "", q = req.query.q ? foldText(String(req.query.q)) : "";
    const list = TITLES.filter((t) => (!cat || t.category === cat) && (!q || foldText(t.name).includes(q)));
    const limit = int(req.query.limit, 100, 1, 500), page = int(req.query.page, 1, 1, 10_000);
    res.json({ total: list.length, page, limit, titles: list.slice((page - 1) * limit, page * limit).map((t) => ({ title: t.name, slug: t.slug, category: t.category, categoryName: t.categoryName })) });
  });
  // title x city combinations for one country: feed your SEO pages / sitemap generator
  app.get("/v1/catalog/combos", (req, res) => {
    const c = resolveCountry(String(req.query.country ?? ""));
    if (!c) return err(res, 400, "country_required", "pass ?country=IN (see /v1/catalog/countries)");
    const all = combos(c.code, req.query.includeMinor === "true"), limit = int(req.query.limit, 1000, 1, 5000), page = int(req.query.page, 1, 1, 100_000);
    const tpl = String(req.query.template ?? config.seoPathTemplate);
    res.json({ country: c.code, total: all.length, page, limit, items: all.slice((page - 1) * limit, page * limit).map((x) => ({ ...x, path: pathFor(/^\/[\w\-{}/.]*$/.test(tpl) ? tpl : config.seoPathTemplate, x) })) });
  });

  // ---------------- sitemaps ----------------
  const xml = (res: express.Response, body: string | null) => (body ? res.type("application/xml").send(body) : err(res, 404, "not_found", "no such sitemap"));
  app.get("/sitemap-index.xml", (req, res) => xml(res, sitemapIndex({ base: req.query.base as string, countries: req.query.countries ? String(req.query.countries).toUpperCase().split(",") : undefined })));
  app.get("/sitemaps/:file", (req, res) => {
    const m = req.params.file.match(/^([A-Z]{2})-(\d+)\.xml$/);
    xml(res, m ? sitemapFile(m[1], Number(m[2]), { base: req.query.base as string, template: req.query.template as string }) : null);
  });

  app.use((_req, res) => err(res, 404, "not_found", "unknown endpoint"));
  app.use((e: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => err(res, 500, "internal_error", e.message));
  return app;
}
