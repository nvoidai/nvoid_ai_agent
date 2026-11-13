import { config } from "../config.js";
import { getText } from "../crawl/http.js";
import { parseJobPostings } from "../crawl/jsonld.js";
import type { City } from "../geo.js";
import type { Emit, RawJob } from "../types.js";
import { ddgGate, ddgSearch } from "./ddg.js";
import { localize } from "./i18n.js";
import { arr, fill, iso, json, openRemote, rssItems, txt, http } from "./util.js";

export interface SearchQ { term: string; cc?: string; city?: City; cityText?: string }
export interface Source {
  id: string; name: string; type: "feed" | "api" | "search";
  /** Take everything the source exposes, page after page (no search term). */
  bulk?: (emit: Emit) => Promise<void>;
  /** Targeted crawl for one skill/title (+ place). `countries` are the countries it can answer for; `cityLevel` = it can filter by city. */
  search?: (q: SearchQ, emit: Emit) => Promise<void>;
  countries?: string[]; cityLevel?: boolean;
}
const U = config.urls; // same object: tests can re-point it
const P = config.maxPagesPerQuery;
/** Page through an API until it runs dry, a page repeats itself, or the page cap is reached. */
async function pages(fetchPage: (n: number) => Promise<RawJob[]>, emit: Emit, first = 1, max = P) {
  let prev = "";
  for (let n = first; n < first + max; n++) {
    const items = await fetchPage(n);
    if (!items.length) break;
    const sig = items[0].url + items[items.length - 1].url;
    if (sig === prev) break; prev = sig;
    await emit(items);
  }
}

// ------------------------- global remote feeds (bulk) -------------------------
const remotive: Source = { id: "remotive", name: "Remotive", type: "feed", bulk: async (emit) => {
  const d = await json(U.remotive);
  await emit(arr(d.jobs).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.candidate_required_location || "Worldwide", url: j.url, description: txt(j.description), salary: j.salary || undefined, postedAt: j.publication_date, remote: openRemote(j.candidate_required_location), employmentType: j.job_type })));
} };
const remoteok: Source = { id: "remoteok", name: "Remote OK", type: "feed", bulk: async (emit) => {
  const d = await json(U.remoteok);
  await emit(arr(d).filter((j) => j?.position).map((j): RawJob => ({ title: j.position, company: j.company, location: j.location || "Worldwide", url: j.url ?? `https://remoteok.com/remote-jobs/${j.slug}`, description: txt(`${(j.tags ?? []).join(" ")} ${j.description ?? ""}`), salaryMin: j.salary_min || undefined, salaryMax: j.salary_max || undefined, currency: j.salary_min ? "USD" : undefined, postedAt: j.date, remote: openRemote(j.location) })));
} };
const wwr: Source = { id: "weworkremotely", name: "We Work Remotely", type: "feed", bulk: async (emit) => {
  await emit(rssItems(await http(U.wwr)).map((i): RawJob => { const k = i.title.indexOf(": "); return { title: k > 0 ? i.title.slice(k + 2) : i.title, company: k > 0 ? i.title.slice(0, k) : undefined, location: i.region || "Worldwide", url: i.link, description: txt(i.description), postedAt: i.pubDate, remote: openRemote(i.region) }; }));
} };
const workingnomads: Source = { id: "workingnomads", name: "Working Nomads", type: "feed", bulk: async (emit) => {
  await emit(arr(await json(U.workingnomads)).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location || "Worldwide", url: j.url, description: txt(`${j.tags ?? ""} ${j.description ?? ""}`), postedAt: j.pub_date, remote: openRemote(j.location) })));
} };
const himalayasMap = (j: any): RawJob => ({ title: j.title, company: j.companyName, location: arr(j.locationRestrictions).join(", ") || "Worldwide", url: j.applicationLink || j.guid, description: txt(j.description || j.excerpt), salaryMin: j.minSalary || undefined, salaryMax: j.maxSalary || undefined, currency: j.currency, postedAt: iso(j.pubDate), remote: openRemote(arr(j.locationRestrictions).join(", ")), employmentType: j.employmentType });
const himalayas: Source = { id: "himalayas", name: "Himalayas", type: "api",
  bulk: (emit) => pages(async (n) => arr((await json(fill(U.himalayasBulk, { offset: (n - 1) * 20 }))).jobs).map(himalayasMap), emit, 1, Math.max(P, 25)),
  search: ({ term }, emit) => pages(async (n) => arr((await json(fill(U.himalayas, { q: term, page: n }))).jobs).map(himalayasMap), emit, 1, 3) };
const jobicy: Source = { id: "jobicy", name: "Jobicy", type: "api",
  bulk: (emit) => jobicyFetch("", emit), search: ({ term }, emit) => jobicyFetch(term, emit) };
async function jobicyFetch(tag: string, emit: Emit) {
  const d = await json(fill(U.jobicy, { q: tag }));
  await emit(arr(d.jobs).map((j): RawJob => { const geo = Array.isArray(j.jobGeo) ? j.jobGeo.join(", ") : j.jobGeo; return { title: j.jobTitle, company: j.companyName, location: geo || "Worldwide", url: j.url, description: txt(j.jobDescription || j.jobExcerpt), salaryMin: j.annualSalaryMin || undefined, salaryMax: j.annualSalaryMax || undefined, currency: j.salaryCurrency, postedAt: j.pubDate, remote: openRemote(geo) }; }));
}

// ------------------------- country sources -------------------------
const themuse: Source = { id: "themuse", name: "The Muse", type: "api", countries: ["US", "GB", "CA"], bulk: (emit) => pages(async (n) =>
  arr((await json(fill(U.themuse, { page: n }))).results).map((j): RawJob => { const loc = arr(j.locations).map((l: any) => l.name).join(" | "); return { title: j.name, company: j.company?.name, location: loc, url: j.refs?.landing_page, description: txt(j.contents), postedAt: j.publication_date, remote: /flexible|remote/i.test(loc) }; }).filter((j) => j.url), emit, 1, Math.max(P, 50)) };
const arbeitnow: Source = { id: "arbeitnow", name: "Arbeitnow", type: "api", countries: ["DE"], bulk: (emit) => pages(async (n) =>
  arr((await json(fill(U.arbeitnow, { page: n }))).data).map((j): RawJob => ({ title: j.title, company: j.company_name, location: j.location ? `${j.location}, Germany` : "Germany", url: j.url, description: txt(j.description), postedAt: iso(j.created_at), remote: !!j.remote, employmentType: arr(j.job_types)[0] })), emit, 1, Math.max(P, 50)) };
const arbeitsagentur: Source = { id: "arbeitsagentur", name: "Bundesagentur für Arbeit", type: "api", countries: ["DE"], cityLevel: true, search: async ({ term, cityText, city }, emit) => {
  const terms = [...new Set([term, localize(term, "de")].filter(Boolean) as string[])];
  for (const t of terms) await pages(async (n) =>
    arr((await json(fill(U.arbeitsagentur, { q: t, wo: city?.name ?? cityText ?? "", page: n }), { headers: { "X-API-Key": "jobboerse-jobsuche" } })).stellenangebote).map((j): RawJob => ({
      title: j.titel ?? j.beruf, company: j.arbeitgeber, location: [j.arbeitsort?.ort, j.arbeitsort?.region, "Germany"].filter(Boolean).join(", "),
      url: `https://www.arbeitsagentur.de/jobsuche/jobdetail/${j.refnr}`, description: `${t} · ${[j.beruf, j.arbeitsort?.ort].filter(Boolean).join(" · ")}`, postedAt: j.aktuelleVeroeffentlichungsdatum })), emit, 1, P);
} };
const mcfMap = (j: any): RawJob => ({ title: j.title, company: j.postedCompany?.name, location: ["Singapore", j.address?.districts?.[0]?.location].filter(Boolean).join(", "), url: j.metadata?.jobDetailsUrl ?? `https://www.mycareersfuture.gov.sg/job/${j.uuid}`, description: txt(j.description), postedAt: j.metadata?.newPostingDate, salaryMin: j.salary?.minimum, salaryMax: j.salary?.maximum, currency: "SGD", employmentType: j.employmentTypes?.[0]?.employmentType });
const mycareersfuture: Source = { id: "mycareersfuture", name: "MyCareersFuture (Singapore)", type: "api", countries: ["SG"],
  bulk: (emit) => pages(async (n) => arr((await json(fill(U.mycareersfuture, { q: "", page0: n - 1 }))).results).map(mcfMap), emit, 1, Math.max(P, 50)),
  search: ({ term }, emit) => pages(async (n) => arr((await json(fill(U.mycareersfuture, { q: term, page0: n - 1 }))).results).map(mcfMap), emit, 1, P) };
const RU_AREA: Record<string, number> = { "RU:moscow": 1, "RU:saint petersburg": 2, "RU:yekaterinburg": 3, "RU:novosibirsk": 4 };
const hh: Source = { id: "hh", name: "HeadHunter (hh.ru)", type: "api", countries: ["RU", "UA", "KZ"], cityLevel: true, search: async ({ term, cc, city }, emit) => {
  const country = cc === "UA" ? { id: 5, name: "Ukraine" } : cc === "KZ" ? { id: 40, name: "Kazakhstan" } : { id: 113, name: "Russia" };
  const area = city && RU_AREA[city.id] ? RU_AREA[city.id] : country.id;
  for (const t of [...new Set([term, localize(term, "ru")].filter(Boolean) as string[])]) await pages(async (n) =>
    arr((await json(fill(U.hh, { q: t, area, page0: n - 1 }), { headers: { "HH-User-Agent": config.hhUserAgent, "user-agent": config.hhUserAgent } })).items).map((j): RawJob => ({
      title: j.name, company: j.employer?.name, location: `${j.area?.name ?? ""}, ${country.name}`, url: j.alternate_url, description: txt(`${j.snippet?.responsibility ?? ""} ${j.snippet?.requirement ?? ""} ${t}`),
      postedAt: j.published_at, salaryMin: j.salary?.from ?? undefined, salaryMax: j.salary?.to ?? undefined, currency: j.salary?.currency, remote: j.schedule?.id === "remote", employmentType: j.employment?.name })), emit, 1, Math.min(P, 20));
} };
const dou: Source = { id: "dou", name: "DOU.ua", type: "feed", countries: ["UA"], search: async ({ term, city }, emit) => {
  await emit(rssItems(await http(fill(U.dou, { q: term }))).map((i): RawJob => { const m = i.title.match(/\s(?:в|at)\s(.+?)(?:,\s*(.+))?$/i); return { title: i.title.replace(/\s(?:в|at)\s.+$/i, ""), company: m?.[1], location: m?.[2] ?? city?.name ?? "Ukraine", url: i.link, description: txt(i.description), postedAt: i.pubDate }; }));
} };

// ------------------------- optional: web search for public ATS job pages (skill x city) -------------------------
const BLOCKED = /(linkedin|naukri|indeed|glassdoor|apna|foundit|monster|shine|timesjobs|instahyre|ziprecruiter|bayt|gulftalent|rozee|seek)\./i;
const LISTING_PAGE = /\bjobs? (in|near|at)\b|^\d+\+?\s.*\bjobs\b|\bjobs\b\s*[-|–]/i;
const web: Source = { id: "web", name: "Web search (public job pages)", type: "search", cityLevel: true, search: async ({ term, city, cityText, cc }, emit) => {
  const where = ` ${city?.name ?? cityText ?? ""}`.trimEnd();
  const dorks = [`site:boards.greenhouse.io "${term}"${where}`, `site:jobs.lever.co "${term}"${where}`, `site:jobs.ashbyhq.com "${term}"${where}`, `site:apply.workable.com "${term}"${where}`, `"${term}"${where} careers "apply now" -site:linkedin.com -site:indeed.com`];
  const hits: { title: string; url: string; snippet: string }[] = [];
  for (const d of dorks) { try { hits.push(...(await ddgGate(() => ddgSearch(d)))); } catch { /* rate-limited: keep what we have */ } }
  const seen = new Set<string>();
  const picks = hits.filter((h) => { try { if (seen.has(h.url) || BLOCKED.test(new URL(h.url).hostname + ".") || LISTING_PAGE.test(h.title)) return false; seen.add(h.url); return true; } catch { return false; } }).slice(0, 25);
  const out: RawJob[] = [];
  for (const h of picks) {
    try { const ld = parseJobPostings(await getText(h.url), h.url); if (ld.length) { out.push({ ...ld[0], url: h.url }); continue; } } catch { /* fall back to snippet */ }
    out.push({ title: h.title.replace(/\s+[-|–].*$/, ""), company: new URL(h.url).hostname.replace(/^(www|boards|jobs|apply)\./, ""), location: city?.name ?? cityText ?? cc, url: h.url, description: h.snippet });
  }
  await emit(out);
} };

export const ALL_SOURCES: Source[] = [remotive, remoteok, wwr, workingnomads, himalayas, jobicy, themuse, arbeitnow, arbeitsagentur, mycareersfuture, hh, dou, web];
export const getSource = (id: string) => ALL_SOURCES.find((s) => s.id === id);
export const ref = (s: Source) => ({ id: s.id, name: s.name, type: s.type });
