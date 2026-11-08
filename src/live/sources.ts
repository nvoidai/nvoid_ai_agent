import * as cheerio from "cheerio";
import { config } from "../config.js";
import type { RawJob } from "../db.js";
import { getText } from "../crawl/http.js";
import { parseJobPostings, stripHtml } from "../crawl/jsonld.js";
import { cityKeys } from "../geo.js";

export interface LiveCtx { q: string; city?: string }
export interface LiveSource { id: string; name: string; fetch(ctx: LiveCtx): Promise<RawJob[]> }

const U = config.liveUrls; // read at call time so tests can point it at a mock
const arr = (x: any): any[] => (Array.isArray(x) ? x : []);
const txt = (h: unknown) => stripHtml(String(h ?? "")).slice(0, 3000);
const iso = (x: unknown) => (typeof x === "number" ? new Date((x < 1e12 ? x * 1000 : x)).toISOString() : x ? String(x) : undefined);
const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(String(v[k] ?? "")));
const isIndia = (city?: string) => !!city && (cityKeys(city).length > 0 || /india/i.test(city));
/** A "remote" job restricted to one country (USA only, Germany only) must not show up for everyone. */
const openRemote = (loc?: string) => !loc || /worldwide|anywhere|global|international|remote|india|apac|asia|work from home|\bwfh\b|flexible/i.test(loc);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function http(url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, {
    ...init,
    headers: { "user-agent": config.userAgent, accept: "application/json,application/rss+xml,text/xml,text/html,*/*", ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(config.liveTimeoutMs * 2), // the engine's own deadline fires first; the slow load still finishes and warms the cache
  });
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).host}`);
  return res.text();
}
const json = async (url: string, init?: RequestInit) => JSON.parse(await http(url, init));

// In-memory cache with in-flight de-duplication. NOT a database: it only keeps big public feeds for a few minutes
// so that many users searching at once do not hammer those sites.
const cache = new Map<string, { at: number; p: Promise<any> }>();
export function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < config.liveCacheMinutes * 60_000) return hit.p;
  const p = loader();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key)); // failures are never cached
  return p;
}
export const clearLiveCache = () => cache.clear();

function rssItems(xml: string) {
  const $ = cheerio.load(xml, { xmlMode: true });
  return $("item").toArray().map((el) => ({
    title: $(el).find("title").first().text().trim(), link: $(el).find("link").first().text().trim(),
    description: $(el).find("description").first().text(), pubDate: $(el).find("pubDate").first().text(),
    region: $(el).find("region").first().text().trim(),
  }));
}

// ---- DuckDuckGo gate: one search at a time, spaced out, so the free endpoint is not abused
let ddgChain: Promise<unknown> = Promise.resolve();
const ddgGate = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = ddgChain.then(() => sleep(config.liveWebGapMs)).then(fn);
  ddgChain = run.catch(() => undefined);
  return run;
};
const BLOCKED = /(linkedin|naukri|indeed|glassdoor|apna|foundit|monster|shine|timesjobs|instahyre|ziprecruiter)\./i;
const LISTING_PAGE = /\bjobs? (in|near|at)\b|^\d+\+?\s.*\bjobs\b|\bjobs\b\s*[-|–]/i;

async function ddgSearch(dork: string) {
  const html = await http(U.ddg, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ q: dork }) });
  const $ = cheerio.load(html);
  const out: { title: string; url: string; snippet: string }[] = [];
  $(".result").each((_, el) => {
    const a = $(el).find("a.result__a").first();
    const href = a.attr("href");
    if (!href) return;
    try {
      const u = new URL(href.startsWith("//") ? "https:" + href : href, "https://duckduckgo.com");
      out.push({ title: a.text().trim(), url: u.searchParams.get("uddg") ?? u.href, snippet: $(el).find(".result__snippet").text().trim() });
    } catch { /* bad link */ }
  });
  return out;
}

export const SOURCES: LiveSource[] = [
  { id: "remotive", name: "Remotive", fetch: async ({ q }) => {
    const d = await cached("remotive:" + q, () => json(fill(U.remotive, { q })));
    return arr(d.jobs).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.candidate_required_location || "Worldwide", url: j.url, description: txt(j.description), salary: j.salary || undefined, postedAt: j.publication_date, remote: openRemote(j.candidate_required_location) }));
  } },

  { id: "arbeitnow", name: "Arbeitnow", fetch: async () => {
    const pages = await Promise.all([1, 2, 3].map((page) => cached("arbeitnow:" + page, () => json(fill(U.arbeitnow, { page }))).catch(() => ({ data: [] }))));
    return pages.flatMap((d) => arr(d.data)).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location, url: j.url, description: txt(j.description), postedAt: iso(j.created_at), remote: !!j.remote && openRemote(j.location) }));
  } },

  { id: "remoteok", name: "Remote OK", fetch: async () => {
    const d = await cached("remoteok", () => json(U.remoteok));
    return arr(d).filter((j) => j?.position).map((j): RawJob => ({ title: j.position, company: j.company, location: j.location || "Worldwide", url: j.url ?? `https://remoteok.com/remote-jobs/${j.slug}`, description: txt(`${(j.tags ?? []).join(" ")} ${j.description ?? ""}`), salary: j.salary_min ? `${j.salary_min}-${j.salary_max} USD` : undefined, postedAt: j.date, remote: openRemote(j.location) }));
  } },

  { id: "weworkremotely", name: "We Work Remotely", fetch: async () => {
    const xml = await cached("wwr", () => http(U.wwr));
    return rssItems(xml).map((i): RawJob => {
      const idx = i.title.indexOf(": ");
      return { title: idx > 0 ? i.title.slice(idx + 2) : i.title, company: idx > 0 ? i.title.slice(0, idx) : undefined, location: i.region || "Worldwide", url: i.link, description: txt(i.description), postedAt: i.pubDate, remote: openRemote(i.region) };
    });
  } },

  { id: "workingnomads", name: "Working Nomads", fetch: async () => {
    const d = await cached("workingnomads", () => json(U.workingnomads));
    return arr(d).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location || "Worldwide", url: j.url, description: txt(`${j.tags ?? ""} ${j.description ?? ""}`), postedAt: j.pub_date, remote: openRemote(j.location) }));
  } },

  { id: "himalayas", name: "Himalayas", fetch: async ({ q }) => {
    let jobs: any[];
    try { jobs = arr((await cached("himalayas:s:" + q, () => json(fill(U.himalayasSearch, { q })))).jobs); }
    catch {
      const pages = await Promise.all([0, 20, 40, 60, 80].map((offset) => cached("himalayas:l:" + offset, () => json(fill(U.himalayas, { offset })))));
      jobs = pages.flatMap((p) => arr(p.jobs));
    }
    return jobs.map((j): RawJob => ({ title: j.title, company: j.companyName, location: arr(j.locationRestrictions).join(", ") || "Worldwide", url: j.applicationLink || j.guid, description: txt(j.description || j.excerpt), salary: j.minSalary ? `${j.minSalary}-${j.maxSalary} ${j.currency ?? ""}`.trim() : undefined, postedAt: iso(j.pubDate), remote: openRemote(arr(j.locationRestrictions).join(", ")) }));
  } },

  { id: "jobicy", name: "Jobicy", fetch: async ({ q, city }) => {
    const urls = [fill(U.jobicy, { q })];
    if (isIndia(city)) urls.push(fill(U.jobicy, { q }) + "&geo=india");
    const ds = await Promise.all(urls.map((u) => cached("jobicy:" + u, () => json(u)).catch(() => ({ jobs: [] }))));
    return ds.flatMap((d) => arr(d.jobs)).map((j): RawJob => ({ title: j.jobTitle, company: j.companyName, location: Array.isArray(j.jobGeo) ? j.jobGeo.join(", ") : j.jobGeo || "Worldwide", url: j.url, description: txt(j.jobDescription || j.jobExcerpt), salary: j.annualSalaryMin ? `${j.annualSalaryMin}-${j.annualSalaryMax} ${j.salaryCurrency ?? ""}`.trim() : undefined, postedAt: j.pubDate, remote: openRemote(Array.isArray(j.jobGeo) ? j.jobGeo.join(", ") : j.jobGeo) }));
  } },

  { id: "themuse", name: "The Muse", fetch: async () => {
    const pages = await Promise.all([1, 2, 3].map((page) => cached("muse:" + page, () => json(fill(U.themuse, { page }))).catch(() => ({ results: [] }))));
    return pages.flatMap((d) => arr(d.results)).map((j): RawJob => {
      const loc = arr(j.locations).map((l: any) => l.name).join(" | ");
      return { title: j.name, company: j.company?.name, location: loc, url: j.refs?.landing_page, description: txt(j.contents), postedAt: j.publication_date, remote: /flexible|remote/i.test(loc) };
    }).filter((j) => j.url);
  } },

  { id: "hn-hiring", name: "HN Who is Hiring", fetch: async ({ q }) => {
    const sid = await cached("hn:thread", async () => (await json(U.hnHiringSearch)).hits?.[0]?.objectID as string);
    if (!sid) return [];
    const d = await cached(`hn:c:${sid}:${q}`, () => json(fill(U.hnComments, { id: sid, q })));
    return arr(d.hits).filter((h) => String(h.parent_id) === String(sid) && h.comment_text).map((h): RawJob => {
      const text = txt(h.comment_text), parts = text.split("|").map((s) => s.trim());
      return { title: parts[1] || text.slice(0, 90), company: parts[0]?.slice(0, 80), location: parts.slice(2, 5).join(" | "), url: `https://news.ycombinator.com/item?id=${h.objectID}`, description: text, postedAt: h.created_at, remote: /remote/i.test(text.slice(0, 250)) };
    });
  } },

  { id: "hn-jobs", name: "HN Jobs (YC startups)", fetch: async () => {
    const ids = arr(await cached("hn:jobstories", () => json(U.hnJobs))).slice(0, 50);
    const items = await Promise.all(ids.map((id) => cached("hn:item:" + id, () => json(fill(U.hnItem, { id }))).catch(() => null)));
    return items.filter((i) => i?.title).map((i): RawJob => ({ title: i.title, company: String(i.title).split(/\s+(?:\(|is hiring|are hiring)/i)[0], location: "", url: i.url || `https://news.ycombinator.com/item?id=${i.id}`, description: txt(i.text), postedAt: iso(i.time) }));
  } },

  // Free web search: finds job pages hosted on public company job boards, then reads their structured job data.
  { id: "web", name: "Web search (ATS-hosted job pages)", fetch: async ({ q, city }) => {
    const where = city ? ` ${city}` : "";
    const dorks = [`site:boards.greenhouse.io "${q}"${where}`, `site:jobs.lever.co "${q}"${where}`, `site:jobs.ashbyhq.com "${q}"${where}`, `site:apply.workable.com "${q}"${where}`, `"${q}"${where} careers "apply now" -site:linkedin.com -site:naukri.com -site:indeed.com`];
    const hits: { title: string; url: string; snippet: string }[] = [];
    for (const d of dorks) { try { hits.push(...(await cached("ddg:" + d, () => ddgGate(() => ddgSearch(d))))); } catch { /* rate-limited: use what we have */ } }
    const seen = new Set<string>();
    const picks = hits.filter((h) => { try { if (seen.has(h.url) || BLOCKED.test(new URL(h.url).hostname + ".") || LISTING_PAGE.test(h.title)) return false; seen.add(h.url); return true; } catch { return false; } }).slice(0, 14);
    const out: RawJob[] = [];
    await Promise.all(picks.map(async (h) => {
      try {
        const ld = parseJobPostings(await cached("page:" + h.url, () => getText(h.url)), h.url);
        if (ld.length) { out.push({ ...ld[0], url: h.url }); return; }
      } catch { /* fall through to the search snippet */ }
      out.push({ title: h.title.replace(/\s+[-|–].*$/, ""), company: new URL(h.url).hostname.replace(/^(www|boards|jobs|apply)\./, ""), location: city, url: h.url, description: h.snippet });
    }));
    return out;
  } },
];

export const sourceEnabled = (id: string) => config.liveSources.includes("all") || config.liveSources.includes(id);
