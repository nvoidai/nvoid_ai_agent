import { config } from "../config.js";
import { candidateJobs, type RawJob } from "../db.js";
import { getText } from "../crawl/http.js";
import { parseJobPostings } from "../crawl/jsonld.js";
import type { City } from "../geo.js";
import { ftsQueryFor } from "../titles.js";
import { ddgGate, ddgSearch } from "./ddg.js";
import { localize } from "./i18n.js";
import { arr, cached, fill, http, iso, json, openRemote, rssItems, txt } from "./util.js";

export interface SourceCtx { q: string; cc?: string; city?: City; cityText?: string }
export interface Source { id: string; name: string; type: "feed" | "api" | "search" | "board"; fetch(ctx: SourceCtx): Promise<RawJob[]> }
const U = config.urls; // same object: tests can re-point it
/** Keeps the answers that worked; if EVERY request failed the source reports an error instead of a fake "0 jobs". */
const settled = async <T>(ps: Promise<T>[]): Promise<T[]> => {
  const rs = await Promise.allSettled(ps);
  const ok = rs.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (!ok.length && rs.length) throw (rs[0] as PromiseRejectedResult).reason;
  return ok;
};

// ------------------------- global remote feeds (every country) -------------------------
const remotive: Source = { id: "remotive", name: "Remotive", type: "feed", fetch: async ({ q }) => {
  const d = await cached("remotive:" + q, () => json(fill(U.remotive, { q })));
  return arr(d.jobs).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.candidate_required_location || "Worldwide", url: j.url, description: txt(j.description), salary: j.salary || undefined, postedAt: j.publication_date, remote: openRemote(j.candidate_required_location), employmentType: j.job_type }));
} };
const remoteok: Source = { id: "remoteok", name: "Remote OK", type: "feed", fetch: async () => {
  const d = await cached("remoteok", () => json(U.remoteok));
  return arr(d).filter((j) => j?.position).map((j): RawJob => ({ title: j.position, company: j.company, location: j.location || "Worldwide", url: j.url ?? `https://remoteok.com/remote-jobs/${j.slug}`, description: txt(`${(j.tags ?? []).join(" ")} ${j.description ?? ""}`), salaryMin: j.salary_min || undefined, salaryMax: j.salary_max || undefined, currency: j.salary_min ? "USD" : undefined, postedAt: j.date, remote: openRemote(j.location) }));
} };
const wwr: Source = { id: "weworkremotely", name: "We Work Remotely", type: "feed", fetch: async () => {
  const xml = await cached("wwr", () => http(U.wwr));
  return rssItems(xml).map((i): RawJob => { const k = i.title.indexOf(": "); return { title: k > 0 ? i.title.slice(k + 2) : i.title, company: k > 0 ? i.title.slice(0, k) : undefined, location: i.region || "Worldwide", url: i.link, description: txt(i.description), postedAt: i.pubDate, remote: openRemote(i.region) }; });
} };
const workingnomads: Source = { id: "workingnomads", name: "Working Nomads", type: "feed", fetch: async () => {
  const d = await cached("workingnomads", () => json(U.workingnomads));
  return arr(d).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location || "Worldwide", url: j.url, description: txt(`${j.tags ?? ""} ${j.description ?? ""}`), postedAt: j.pub_date, remote: openRemote(j.location) }));
} };
const himalayas: Source = { id: "himalayas", name: "Himalayas", type: "api", fetch: async ({ q }) => {
  const d = await cached("himalayas:" + q, () => json(fill(U.himalayas, { q })));
  return arr(d.jobs).map((j): RawJob => ({ title: j.title, company: j.companyName, location: arr(j.locationRestrictions).join(", ") || "Worldwide", url: j.applicationLink || j.guid, description: txt(j.description || j.excerpt), salaryMin: j.minSalary || undefined, salaryMax: j.maxSalary || undefined, currency: j.currency, postedAt: iso(j.pubDate), remote: openRemote(arr(j.locationRestrictions).join(", ")), employmentType: j.employmentType }));
} };
const jobicy: Source = { id: "jobicy", name: "Jobicy", type: "api", fetch: async ({ q }) => {
  const d = await cached("jobicy:" + q, () => json(fill(U.jobicy, { q })));
  return arr(d.jobs).map((j): RawJob => { const geo = Array.isArray(j.jobGeo) ? j.jobGeo.join(", ") : j.jobGeo; return { title: j.jobTitle, company: j.companyName, location: geo || "Worldwide", url: j.url, description: txt(j.jobDescription || j.jobExcerpt), salaryMin: j.annualSalaryMin || undefined, salaryMax: j.annualSalaryMax || undefined, currency: j.salaryCurrency, postedAt: j.pubDate, remote: openRemote(geo) || /^(india|usa|uk)$/i.test(String(geo)) }; });
} };

// ------------------------- country sources -------------------------
const themuse: Source = { id: "themuse", name: "The Muse", type: "api", fetch: async () => {
  const pages = await settled([1, 2, 3, 4, 5].map((page) => cached("muse:" + page, () => json(fill(U.themuse, { page })))));
  return pages.flatMap((d) => arr(d.results)).map((j): RawJob => { const loc = arr(j.locations).map((l: any) => l.name).join(" | "); return { title: j.name, company: j.company?.name, location: loc, url: j.refs?.landing_page, description: txt(j.contents), postedAt: j.publication_date, remote: /flexible|remote/i.test(loc) }; }).filter((j) => j.url);
} };
const arbeitnow: Source = { id: "arbeitnow", name: "Arbeitnow", type: "api", fetch: async () => {
  const pages = await settled([1, 2, 3].map((page) => cached("arbeitnow:" + page, () => json(fill(U.arbeitnow, { page })))));
  return pages.flatMap((d) => arr(d.data)).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location ? `${j.location}, Germany` : "Germany", url: j.url, description: txt(j.description), postedAt: iso(j.created_at), remote: !!j.remote, employmentType: arr(j.job_types)[0] }));
} };
const arbeitsagentur: Source = { id: "arbeitsagentur", name: "Bundesagentur für Arbeit", type: "api", fetch: async ({ q, cityText }) => {
  const queries = [...new Set([q, localize(q, "de")].filter(Boolean) as string[])];
  const calls: string[] = [];
  for (const qq of queries) { if (cityText) calls.push(fill(U.arbeitsagentur, { q: qq }) + `&wo=${encodeURIComponent(cityText)}`); calls.push(fill(U.arbeitsagentur, { q: qq })); }
  const ds = await settled(calls.slice(0, 3).map((u) => cached("ba:" + u, () => json(u, { headers: { "X-API-Key": "jobboerse-jobsuche" } }))));
  return ds.flatMap((d) => arr(d.stellenangebote)).map((j): RawJob => ({
    title: j.titel ?? j.beruf, company: j.arbeitgeber, location: [j.arbeitsort?.ort, j.arbeitsort?.region, "Germany"].filter(Boolean).join(", "),
    url: `https://www.arbeitsagentur.de/jobsuche/jobdetail/${j.refnr}`, description: [j.beruf, j.arbeitsort?.ort].filter(Boolean).join(" · "), postedAt: j.aktuelleVeroeffentlichungsdatum,
  }));
} };
const mycareersfuture: Source = { id: "mycareersfuture", name: "MyCareersFuture (Singapore)", type: "api", fetch: async ({ q }) => {
  const d = await cached("mcf:" + q, () => json(fill(U.mycareersfuture, { q })));
  return arr(d.results).map((j): RawJob => ({
    title: j.title, company: j.postedCompany?.name, location: ["Singapore", j.address?.districts?.[0]?.location].filter(Boolean).join(", "), url: j.metadata?.jobDetailsUrl ?? `https://www.mycareersfuture.gov.sg/job/${j.uuid}`,
    description: txt(j.description), postedAt: j.metadata?.newPostingDate, salaryMin: j.salary?.minimum, salaryMax: j.salary?.maximum, currency: "SGD", employmentType: j.employmentTypes?.[0]?.employmentType,
  }));
} };
const RU_AREA: Record<string, number> = { "RU:moscow": 1, "RU:saint petersburg": 2, "RU:yekaterinburg": 3, "RU:novosibirsk": 4 };
const hh: Source = { id: "hh", name: "HeadHunter (hh.ru)", type: "api", fetch: async ({ q, cc, city }) => {
  const country = cc === "UA" ? { id: 5, name: "Ukraine" } : cc === "KZ" ? { id: 40, name: "Kazakhstan" } : { id: 113, name: "Russia" };
  const areas = [...new Set([city && RU_AREA[city.id] ? RU_AREA[city.id] : 0, country.id].filter(Boolean))];
  const queries = [...new Set([q, localize(q, "ru")].filter(Boolean) as string[])];
  const calls = areas.flatMap((a) => queries.map((qq) => fill(U.hh, { q: qq, area: a })));
  const ds = await settled(calls.slice(0, 4).map((u) => cached("hh:" + u, () => json(u, { headers: { "HH-User-Agent": config.hhUserAgent, "user-agent": config.hhUserAgent } }))));
  return ds.flatMap((d) => arr(d.items)).map((j): RawJob => ({
    title: j.name, company: j.employer?.name, location: `${j.area?.name ?? ""}, ${country.name}`, url: j.alternate_url,
    description: txt(`${j.snippet?.responsibility ?? ""} ${j.snippet?.requirement ?? ""}`), postedAt: j.published_at,
    salaryMin: j.salary?.from ?? undefined, salaryMax: j.salary?.to ?? undefined, currency: j.salary?.currency, remote: j.schedule?.id === "remote", employmentType: j.employment?.name,
  }));
} };
const dou: Source = { id: "dou", name: "DOU.ua", type: "feed", fetch: async ({ q, city }) => {
  const xml = await cached("dou:" + q, () => http(fill(U.dou, { q })));
  return rssItems(xml).map((i): RawJob => { const m = i.title.match(/\s(?:в|at)\s(.+?)(?:,\s*(.+))?$/i); return { title: i.title.replace(/\s(?:в|at)\s.+$/i, ""), company: m?.[1], location: m?.[2] ?? city?.name ?? "Ukraine", url: i.link, description: txt(i.description), postedAt: i.pubDate }; });
} };

// ------------------------- free web search (public job pages hosted on company job boards) -------------------------
const BLOCKED = /(linkedin|naukri|indeed|glassdoor|apna|foundit|monster|shine|timesjobs|instahyre|ziprecruiter|bayt|gulftalent|rozee|seek)\./i;
const LISTING_PAGE = /\bjobs? (in|near|at)\b|^\d+\+?\s.*\bjobs\b|\bjobs\b\s*[-|–]/i;
const web: Source = { id: "web", name: "Web search (public job pages)", type: "search", fetch: async ({ q, city, cityText, cc }) => {
  const where = ` ${city?.name ?? cityText ?? ""}`.trimEnd();
  const dorks = [`site:boards.greenhouse.io "${q}"${where}`, `site:jobs.lever.co "${q}"${where}`, `site:jobs.ashbyhq.com "${q}"${where}`, `site:apply.workable.com "${q}"${where}`, `"${q}"${where} careers "apply now" -site:linkedin.com -site:indeed.com`];
  const hits: { title: string; url: string; snippet: string }[] = [];
  for (const d of dorks) { try { hits.push(...(await cached("ddg:" + d, () => ddgGate(() => ddgSearch(d))))); } catch { /* rate-limited: keep what we have */ } }
  const seen = new Set<string>();
  const picks = hits.filter((h) => { try { if (seen.has(h.url) || BLOCKED.test(new URL(h.url).hostname + ".") || LISTING_PAGE.test(h.title)) return false; seen.add(h.url); return true; } catch { return false; } }).slice(0, 12);
  const out: RawJob[] = [];
  await Promise.all(picks.map(async (h) => {
    try { const ld = parseJobPostings(await cached("page:" + h.url, () => getText(h.url)), h.url); if (ld.length) { out.push({ ...ld[0], url: h.url }); return; } } catch { /* fall back to snippet */ }
    out.push({ title: h.title.replace(/\s+[-|–].*$/, ""), company: new URL(h.url).hostname.replace(/^(www|boards|jobs|apply)\./, ""), location: city?.name ?? cityText ?? cc, url: h.url, description: h.snippet });
  }));
  return out;
} };

// ------------------------- optional company-board index (RAM only) -------------------------
const boards: Source = { id: "boards", name: "Company career pages", type: "board", fetch: async ({ q }) => {
  const fts = ftsQueryFor(q);
  return fts ? candidateJobs(fts, 2000).map((j): RawJob => ({ title: j.title, company: j.company, location: j.location, url: j.url, description: j.description, remote: j.remote, postedAt: j.postedAt, salary: j.salary })) : [];
} };

export const ALL_SOURCES: Source[] = [remotive, remoteok, wwr, workingnomads, himalayas, jobicy, themuse, arbeitnow, arbeitsagentur, mycareersfuture, hh, dou, web, boards];
const GLOBAL = ["remotive", "remoteok", "weworkremotely", "workingnomads", "himalayas", "jobicy", "boards"];
const BY_COUNTRY: Record<string, string[]> = { DE: ["arbeitsagentur", "arbeitnow"], SG: ["mycareersfuture"], RU: ["hh"], KZ: ["hh"], UA: ["hh", "dou"], US: ["themuse"], GB: ["themuse"], CA: ["themuse"] };
const NO_WEB = new Set(["DE", "SG", "RU", "UA"]); // these have a strong native source; web search stays for everyone else

export function selectSources(cc?: string): Source[] {
  const ids = new Set([...GLOBAL, ...(cc ? BY_COUNTRY[cc] ?? [] : []), ...(cc && NO_WEB.has(cc) ? [] : ["web"])]);
  return ALL_SOURCES.filter((s) => ids.has(s.id) && (config.sources.includes("all") || config.sources.includes(s.id)));
}
