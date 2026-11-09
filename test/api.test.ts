/**
 * End-to-end test of the stateless jobs API against a local mock internet.
 * Run: npm test
 */
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const { config } = await import("../src/config.js");
const db = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { findJobs, clearCache } = await import("../src/query.js");
const { clearFeedCache } = await import("../src/sources/util.js");
const { COUNTRIES, TITLES } = await import("../src/catalog/index.js");
const { resolveCity, resolveCountry, matchPlace } = await import("../src/geo.js");
const { resolveTitle } = await import("../src/titles.js");
const { twoLine } = await import("../src/summary.js");
const { loadRegistry, saveRegistry } = await import("../src/registry.js");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };

// ------------------------------------------------------------------ 1. catalog
const required = ["IN", "US", "AE", "SA", "RU", "SG", "UA", "PK", "DE", "AU"];
check("catalog: 300+ unique job titles", TITLES.length >= 300 && new Set(TITLES.map((t) => t.slug)).size === TITLES.length, `${TITLES.length}`);
check("catalog: the 10 requested countries + more (25), each with 6+ cities", required.every((c) => COUNTRIES.some((x) => x.code === c)) && COUNTRIES.length >= 25 && COUNTRIES.every((c) => c.code === "SG" || c.cities.length >= 6), COUNTRIES.map((c) => c.code + c.cities.length).join(" "));
check("catalog: requested titles exist (nodejs developer, devops engineer, ui ux designer)", ["nodejs-developer", "devops-engineer", "ui-ux-designer", "dotnet-developer", "cpp-developer"].every((s) => TITLES.some((t) => t.slug === s)), TITLES.filter((t) => /node|devops|ui/i.test(t.name)).map((t) => t.slug).join());
const cityOf = (name: string, cc?: string) => resolveCity(name, cc).city?.id;
check("cities resolve across countries and languages", [["Noida", "IN"], ["Dubai", "AE"], ["Riyadh", "SA"], ["Москва", "RU"], ["Санкт-Петербург", "RU"], ["Київ", "UA"], ["Kiev", "UA"], ["Karachi", "PK"], ["München", "DE"], ["Sydney", "AU"], ["Singapore", "SG"], ["Bangalore", "IN"], ["Gurugram", "IN"]].every(([n, cc]) => cityOf(n)?.startsWith(cc + ":")), "");
check("same city name in two countries is resolved inside the given country (Hyderabad IN vs PK)", cityOf("Hyderabad", "PK") === "PK:hyderabad" && cityOf("Hyderabad", "IN") === "IN:hyderabad" && cityOf("Hyderabad") === "IN:hyderabad");
check("country names, codes, native names and slugs resolve", ["india", "IN", "UAE", "Saudi Arabia", "Россия", "Deutschland", "united-states", "uk"].every((x) => !!resolveCountry(x)));
const noida = resolveCity("Noida", "IN");
check("place matching: Noida exact, Gurgaon nearby, Mumbai country-level, Berlin and 'Remote - Germany' excluded, Worldwide remote", matchPlace({ location: "Greater Noida, India", remote: false }, noida).level === "exact" && matchPlace({ location: "Gurugram", remote: false }, noida).level === "nearby" && matchPlace({ location: "Mumbai, India", remote: false }, noida).level === "country" && matchPlace({ location: "Berlin, Germany", remote: false }, noida).level === "none" && matchPlace({ location: "Remote - Germany", remote: true }, noida).level === "none" && matchPlace({ location: "Worldwide", remote: true }, noida).level === "remote");
check("'Delhi NCR' makes Gurgaon and Noida exact", matchPlace({ location: "Gurgaon", remote: false }, resolveCity("Delhi NCR", "IN")).level === "exact");
check("title resolution: slug, typo-free variants and unknown titles", resolveTitle("nodejs-developer").text === "Node.js Developer" && resolveTitle("node js dev").text === "Node.js Developer" && resolveTitle("Underwater Welder").entry === undefined && resolveTitle("Underwater Welder").text === "Underwater Welder");
check("two-line summary: <= 2 sentences, <= 240 chars", (() => { const s = twoLine("First sentence here. Second one is here too! Third must go. Fourth.", "x"); return s === "First sentence here. Second one is here too!" && twoLine("a".repeat(500), "x").length <= 240; })());

// ------------------------------------------------------------------ 2. mock internet
const now = new Date().toISOString();
const hits: Record<string, number> = {};
const seen: string[] = [];
let base = "";
const ld = (title: string, city: string, country: string, org = "WebCo") => `<html><head><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title, description: "<p>Build Node.js services.</p>", hiringOrganization: { name: org }, jobLocation: { address: { addressLocality: city, addressCountry: country } } })}</script></head></html>`;
const mock = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x"), u = url.pathname, q = (url.searchParams.get("q") ?? url.searchParams.get("search") ?? url.searchParams.get("text") ?? url.searchParams.get("was") ?? url.searchParams.get("tag") ?? "").toLowerCase();
  hits[u] = (hits[u] ?? 0) + 1; seen.push(req.url ?? "");
  const json = (o: unknown, code = 200) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u === "/remotive") return json({ jobs: [
    { title: "Node.js Developer", company_name: "RemoCo", candidate_required_location: "Worldwide", url: `${base}/j/r1`, description: "<p>Build APIs with Node.js and Express. Great team.</p>", publication_date: now, job_type: "full_time" },
    { title: "Node.js Developer", company_name: "USCo", candidate_required_location: "USA Only", url: `${base}/j/r2`, description: "Node", publication_date: now },
    { title: "Marketing Lead", company_name: "RemoCo", candidate_required_location: "Worldwide", url: `${base}/j/r3`, description: "brand", publication_date: now },
    ...(q.includes("software") ? [{ title: "Software Developer", company_name: "RelatedCo", candidate_required_location: "Worldwide", url: `${base}/j/r4`, description: "General software role.", publication_date: now }] : []),
    ...(q.includes("plumber") ? [{ title: "Plumber", company_name: "PipeCo", candidate_required_location: "Worldwide", url: `${base}/j/r5`, description: "Pipes.", publication_date: now }] : []),
  ] });
  if (u === "/remoteok") return json([{ legal: "terms" }, { position: "NodeJS Engineer", company: "OkCo", location: "Worldwide", url: `${base}/j/ok1`, tags: ["node"], date: now, salary_min: 60000, salary_max: 90000 }]);
  if (u === "/wwr.rss") { res.setHeader("content-type", "application/rss+xml"); return res.end(`<rss><channel><item><title>WwrCo: Node.js Developer</title><region>Anywhere in the World</region><link>${base}/j/w1</link><description>Node APIs.</description><pubDate>${now}</pubDate></item></channel></rss>`); }
  if (u === "/workingnomads") return setTimeout(() => json([{ title: "Node Developer", company_name: "NomadCo", location: "Worldwide", url: `${base}/j/n1`, description: "Node.", pub_date: now }]), 1300);
  if (u === "/himalayas") return json({ error: "boom" }, 500);
  if (u === "/jobicy") return setTimeout(() => json({ jobs: [] }), 6000);
  if (u === "/muse") return json({ results: url.searchParams.get("page") === "1" ? [{ name: "Software Engineer", company: { name: "NYCo" }, locations: [{ name: "New York, NY" }], refs: { landing_page: `${base}/j/m1` }, contents: "<p>Build things.</p>", publication_date: now }] : [] });
  if (u === "/arbeitnow") return json({ data: url.searchParams.get("page") === "1" ? [{ title: "Plumber", company_name: "DeCo", location: "Berlin", remote: false, url: `${base}/j/a1`, description: "Pipes", created_at: Math.floor(Date.now() / 1000) }] : [] });
  if (u === "/ba") {
    const wo = url.searchParams.get("wo");
    return json({ stellenangebote: wo ? [{ titel: "Java Developer (m/w/d)", beruf: "Softwareentwickler/in", refnr: "10001-BER-S", arbeitgeber: "BerlinTech GmbH", arbeitsort: { ort: "Berlin", region: "Berlin" }, aktuelleVeroeffentlichungsdatum: "2026-11-01" }] : [{ titel: "Java Developer", beruf: "Softwareentwickler/in", refnr: "10002-MUC-S", arbeitgeber: "MunichSoft AG", arbeitsort: { ort: "München", region: "Bayern" }, aktuelleVeroeffentlichungsdatum: "2026-11-02" }] });
  }
  if (u === "/mcf") return json({ results: [{ uuid: "abc", title: "Java Developer", postedCompany: { name: "SG Bank" }, address: { districts: [{ location: "Raffles Place" }] }, description: "<p>Build trading systems. Join us.</p>", salary: { minimum: 6000, maximum: 9000 }, employmentTypes: [{ employmentType: "Full Time" }], metadata: { jobDetailsUrl: `${base}/j/sg1`, newPostingDate: "2026-11-03" } }] });
  if (u === "/hh") {
    const area = url.searchParams.get("area");
    return json({ items: [{ name: area === "1" ? "Node.js разработчик" : "Node.js разработчик (удалённо)", alternate_url: `${base}/j/hh${area}`, area: { name: area === "1" ? "Москва" : "Казань" }, employer: { name: "Яндекс" }, snippet: { requirement: "Опыт <highlighttext>Node.js</highlighttext> от 2 лет.", responsibility: "Разработка API." }, published_at: "2026-11-02T10:00:00+0300", salary: { from: 250000, to: 350000, currency: "RUR" }, schedule: { id: area === "1" ? "fullDay" : "remote" } }] });
  }
  if (u === "/dou") { res.setHeader("content-type", "application/rss+xml"); return res.end(`<rss><channel><item><title>Node.js developer в Ajax Systems, Київ</title><link>${base}/j/dou1</link><description>Backend on Node.js.</description><pubDate>${now}</pubDate></item></channel></rss>`); }
  if (u === "/ddg") return res.end(`<html><body><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(base + "/job/web1")}">Node.js Developer - WebCo</a></div><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://www.naukri.com/x")}">Node dev - Naukri</a></div><div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(base + "/job/web2")}">Node.js Developer - DubaiCo</a></div></body></html>`);
  if (u === "/job/web1") { res.setHeader("content-type", "text/html"); return res.end(ld("Node.js Developer", "Noida", "IN")); }
  if (u === "/job/web2") { res.setHeader("content-type", "text/html"); return res.end(ld("Node.js Developer", "Dubai", "United Arab Emirates", "DubaiCo")); }
  res.statusCode = 404; res.end("nf");
});
await new Promise<void>((r) => mock.listen(0, r));
base = `http://localhost:${(mock.address() as any).port}`;
const U = (o: Record<string, string>) => Object.assign(config.urls, o);
const mockUrls = {
  remotive: `${base}/remotive?q={q}`, remoteok: `${base}/remoteok`, wwr: `${base}/wwr.rss`, workingnomads: `${base}/workingnomads`, himalayas: `${base}/himalayas?q={q}`, jobicy: `${base}/jobicy?tag={q}`,
  themuse: `${base}/muse?page={page}`, arbeitnow: `${base}/arbeitnow?page={page}`, arbeitsagentur: `${base}/ba?was={q}&page=1&size=50`, mycareersfuture: `${base}/mcf?search={q}&limit=50&page=0`,
  hh: `${base}/hh?text={q}&area={area}&per_page=50&page=0`, dou: `${base}/dou?search={q}`, ddg: `${base}/ddg`,
};
U(mockUrls);
Object.assign(config, { fastDeadlineMs: 700, sourceTimeoutMs: 2500, relatedDeadlineMs: 700, webGapMs: 0, hostDelayMs: 0, cacheTtlMs: 600_000 });

const app = createApp();
const server = http.createServer(app);
await new Promise<void>((r) => server.listen(0, r));
const api = `http://localhost:${(server.address() as any).port}`;
const get = async (p: string, headers: Record<string, string> = {}) => { const r = await fetch(api + p, { headers }); const t = await r.text(); let body: any = t; try { body = JSON.parse(t); } catch { /* xml */ } return { status: r.status, body, headers: r.headers }; };

// board index (RAM): two Noida jobs and a Welder in Mumbai
db.upsertJob({ title: "Node.js Developer", company: "BoardCo", location: "Noida, Uttar Pradesh, India", url: "https://boardco.test/j/1", description: "APIs with Node.js. Strong team." }, { source: "public", provider: "greenhouse" });
db.upsertJob({ title: "Backend Developer", company: "BoardCo2", location: "Greater Noida", url: "https://boardco.test/j/2", description: "We use Node.js and Express." }, { source: "public", provider: "lever" });
db.upsertJob({ title: "Welder", company: "SteelCo", location: "Mumbai, India", url: "https://steelco.test/j/1", description: "Welding work." }, { source: "public", provider: "lever" });

// ------------------------------------------------------------------ 3. the main search: nodejs developer / India / Noida
const t0 = Date.now();
const first = await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=50");
const firstMs = Date.now() - t0;
const r1 = first.body;
console.log("   sources:", Object.entries(r1.meta.sources).map(([k, v]: any) => `${k}:${v.status}`).join("  "));
console.log("   jobs:\n      " + r1.jobs.map((j: any) => `${j.score} ${j.title} | ${j.company} | ${j.location.raw} | ${j.match.title}/${j.match.location} | ${j.source.id}`).join("\n      "));
check("200 OK; first (uncached) response arrives by the fast deadline, not when the slowest source finishes", first.status === 200 && firstMs < config.fastDeadlineMs + 900, `${firstMs}ms`);
check("query is normalised: canonical title, country, city, category", r1.query.title === "Node.js Developer" && r1.query.titleSlug === "nodejs-developer" && r1.query.country.code === "IN" && r1.query.city.slug === "noida" && r1.query.category === "Software Engineering", JSON.stringify(r1.query));
const need = ["id", "title", "company", "location", "remote", "match", "score", "summary", "postedAt", "employmentType", "salary", "source", "url"];
check("schema: every job has the documented fields, a source link, and NO full description", r1.jobs.every((j: any) => need.every((k) => k in j) && !("description" in j) && /^https?:\/\//.test(j.url) && j.source.id && "countryCode" in j.location), JSON.stringify(r1.jobs[0]));
check("summary is at most two sentences and 240 characters", r1.jobs.every((j: any) => j.summary.length <= 240 && (j.summary.match(/[.!?](\s|$)/g) ?? []).length <= 2));
check("Noida jobs (web search, boards) are exact matches and ranked first", r1.jobs[0].match.location === "exact" && r1.jobs.filter((j: any) => j.match.location === "exact").map((j: any) => j.company).sort().join() === "BoardCo,BoardCo2,WebCo", r1.jobs.map((j: any) => j.company + ":" + j.match.location).join());
check("remote/worldwide jobs included below local ones; 'USA Only' and Dubai-only jobs excluded for Noida", r1.jobs.some((j: any) => j.company === "RemoCo" && j.match.location === "remote") && !r1.jobs.some((j: any) => /USCo|DubaiCo|NYCo/.test(j.company)));
check("same title from different sites is not shown twice", r1.jobs.filter((j: any) => j.title.toLowerCase().includes("node") && j.company === "RemoCo").length === 1);
check("naukri result from web search dropped (login-walled)", !r1.jobs.some((j: any) => /naukri/.test(j.url)));
check("few exact results -> automatically widened to the related title, flagged honestly", r1.meta.fallback === "related_title" && r1.jobs.some((j: any) => j.company === "RelatedCo" && j.match.title === "related") && r1.meta.notes.some((n: string) => /related title/.test(n)), JSON.stringify(r1.meta));
check("broken source = error, slow source = pending/timeout, the response is still 200 with the rest", r1.meta.sources.himalayas.status === "error" && r1.meta.sources.jobicy.status === "pending" && ["pending", "timeout", "ok"].includes(r1.meta.sources.workingnomads.status) && r1.meta.sources.remotive.status === "ok" && r1.meta.sources.web.status === "ok", JSON.stringify(r1.meta.sources));
check("salary parsed when the source has it (Remote OK)", r1.jobs.find((j: any) => j.company === "OkCo")?.salary?.min === 60000);

// ------------------------------------------------------------------ 4. cache, completion, single-flight, speed
const t1 = Date.now();
const cachedRes = await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=50");
check("second identical request is served from memory in milliseconds", cachedRes.body.meta.cached === true && Date.now() - t1 < 150, `${Date.now() - t1}ms`);
await new Promise((r) => setTimeout(r, 2800)); // slow sources finish and complete the cached entry
const done = (await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=50")).body;
check("slow source that finished late completed the cache entry for the next request", done.meta.complete === true && done.meta.sources.workingnomads.status === "ok" && done.meta.sources.jobicy.status === "timeout" && done.jobs.some((j: any) => j.company === "NomadCo"), JSON.stringify(done.meta.sources));
clearCache(); clearFeedCache(); seen.length = 0;
await Promise.all(Array.from({ length: 8 }, () => get("/v1/jobs?title=nodejs%20developer&country=IN&city=Delhi")));
const sameQ = seen.filter((x) => x.startsWith("/remotive") && /q=Node\.js(%20|\+)Developer/.test(x)).length;
check("8 simultaneous identical requests cause ONE request per source for the same query (single-flight)", sameQ === 1, String(sameQ));

// ------------------------------------------------------------------ 5. pagination
const all = (await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=50")).body;
const pages: any[] = []; let p = 1;
while (true) { const r = (await get(`/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=3&page=${p}`)).body; pages.push(r); if (!r.hasNext) break; p++; if (p > 20) break; }
const ids = pages.flatMap((r) => r.jobs.map((j: any) => j.id));
check("pagination: pages are consistent, no duplicates, union = total", new Set(ids).size === ids.length && ids.length === all.total && pages[0].totalPages === pages.length && pages[0].hasPrev === false && pages.at(-1).hasNext === false, `${ids.length}/${all.total} pages=${pages.length}`);
const beyond = await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=3&page=999");
check("page beyond the end -> 200 with empty jobs (never an error)", beyond.status === 200 && beyond.body.jobs.length === 0 && beyond.body.total === all.total);
const byDate = (await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&sort=date&limit=50")).body;
check("sort=date available (default is relevance)", byDate.query.sort === "date" && byDate.total === all.total);

// ------------------------------------------------------------------ 6. "never empty"
const sparse = (await get("/v1/jobs?title=Node.js%20Developer&country=IN&city=Jodhpur&limit=50")).body;
check("catalog title in a tiny city: still returns jobs (country-level, nearby, remote), clearly labelled", sparse.total > 0 && sparse.jobs.some((j: any) => j.match.location === "remote" || j.match.location === "country") && !sparse.jobs.some((j: any) => j.match.location === "exact"), JSON.stringify(sparse.meta.counts));
const odd = (await get("/v1/jobs?title=Underwater%20Welder&country=IN&city=Jodhpur")).body;
check("title nobody lists: falls back to the core word ('welder'), flagged as related", odd.total > 0 && odd.jobs[0].title === "Welder" && odd.jobs[0].match.title === "related" && odd.meta.fallback === "related_title", JSON.stringify(odd.meta));
const none = await get("/v1/jobs?title=zzqx%20flibbertigibbet&country=IN&city=Noida");
check("a title with no jobs anywhere: 200, empty list, honest note (no invented data)", none.status === 200 && none.body.total === 0 && none.body.meta.notes.some((n: string) => /no public jobs/.test(n)));
const unk = (await get("/v1/jobs?title=nodejs%20developer&country=Atlantis&city=Noida")).body;
check("unknown country is ignored with a note; country inferred from the city", unk.query.country?.code === "IN" && unk.meta.notes.some((n: string) => /Atlantis/.test(n)));
const noCity = (await get("/v1/jobs?title=nodejs%20developer&country=IN")).body;
check("country only (no city) works", noCity.status === undefined && noCity.total > 0 && noCity.query.city === null);
const pk = (await get("/v1/jobs?title=welder&country=PK&city=Hyderabad")).body;
check("Hyderabad inside Pakistan resolves to the Pakistani city", pk.query.country.code === "PK" && pk.query.city.name === "Hyderabad");

// ------------------------------------------------------------------ 7. country-specific sources
seen.length = 0;
const de = (await get("/v1/jobs?title=Java%20Developer&country=DE&city=Berlin&limit=50")).body;
check("Germany: Bundesagentur queried with the city (wo=Berlin) and a German variant of the title", seen.some((x) => /wo=Berlin/.test(x) && /was=Java(%20|\+)Developer/.test(x)) && seen.some((x) => /was=Java(%20|\+)entwickler/i.test(x)), seen.filter((x) => x.startsWith("/ba")).join(" "));
check("Germany: Berlin job exact, Munich job country-level, links point to arbeitsagentur.de, location parsed", de.jobs.find((j: any) => j.company === "BerlinTech GmbH")?.match.location === "exact" && de.jobs.find((j: any) => j.company === "MunichSoft AG")?.match.location === "country" && de.jobs[0].url.includes("arbeitsagentur.de/jobsuche/jobdetail/") && de.jobs[0].location.countryCode === "DE", JSON.stringify(de.jobs.map((j: any) => [j.company, j.match.location])));
const sg = (await get("/v1/jobs?title=Java%20Developer&country=SG&city=Singapore")).body;
check("Singapore: MyCareersFuture job with salary in SGD, exact city", sg.jobs.find((j: any) => j.company === "SG Bank")?.salary?.currency === "SGD" && sg.jobs.find((j: any) => j.company === "SG Bank")?.salary?.max === 9000 && sg.jobs.find((j: any) => j.company === "SG Bank")?.match.location === "exact");
seen.length = 0;
const ru = (await get("/v1/jobs?title=Node.js%20Developer&country=RU&city=Moscow&limit=50")).body;
check("Russia: hh.ru queried for Moscow (area=1) AND the whole country (113), Russian title variant used", seen.some((x) => /area=1&/.test(x)) && seen.some((x) => /area=113&/.test(x)) && seen.some((x) => /%D1%80%D0%B0%D0%B7%D1%80%D0%B0%D0%B1%D0%BE%D1%82%D1%87%D0%B8%D0%BA/.test(x)), seen.filter((x) => x.startsWith("/hh")).join(" "));
const moscowJob = ru.jobs.find((j: any) => j.location.raw.includes("Москва"));
check("Russia: Cyrillic job matched to Moscow (exact), Kazan job country-level, salary in RUR, HTML stripped", moscowJob?.match.location === "exact" && moscowJob.location.city === "Moscow" && moscowJob.salary.min === 250000 && !/<|>/.test(moscowJob.summary) && ru.jobs.some((j: any) => ["country", "remote"].includes(j.match.location) && /Казань/.test(j.location.raw)), JSON.stringify(moscowJob));
const ua = (await get("/v1/jobs?title=Node.js%20Developer&country=UA&city=Kyiv")).body;
check("Ukraine: hh.ru (area 5) + DOU.ua feed, Київ recognised as Kyiv", ua.meta.sources.hh.status === "ok" && ua.meta.sources.dou.status === "ok" && ua.jobs.some((j: any) => j.source.id === "dou" && j.location.city === "Kyiv"), JSON.stringify(ua.meta.sources));
const ae = (await get("/v1/jobs?title=Node.js%20Developer&country=AE&city=Dubai")).body;
check("UAE/Dubai: web-search job found and exact; Noida job excluded", ae.jobs.some((j: any) => j.company === "DubaiCo" && j.match.location === "exact") && !ae.jobs.some((j: any) => j.company === "WebCo" && j.match.location === "exact"));
const us = (await get("/v1/jobs?title=Software%20Engineer&country=US&city=New%20York")).body;
check("United States: The Muse job in New York exact", us.jobs.some((j: any) => j.company === "NYCo" && j.match.location === "exact"));

// ------------------------------------------------------------------ 8. SEO helpers
const slugRes = (await get("/v1/jobs/india/noida/nodejs-developer?limit=50")).body;
check("SEO path /v1/jobs/india/noida/nodejs-developer = same result as the query form", slugRes.total === all.total && slugRes.query.title === "Node.js Developer");
const ld2 = (await get("/v1/jobs?title=nodejs%20developer&country=IN&city=Noida&limit=2&jsonld=true")).body;
check("jsonld=true returns a schema.org ItemList for the page", ld2.jsonld["@type"] === "ItemList" && ld2.jsonld.numberOfItems === all.total && ld2.jsonld.itemListElement.length === 2 && ld2.jsonld.itemListElement[0].position === 1);
const combos = (await get("/v1/catalog/combos?country=IN&limit=5")).body;
check("catalog/combos: title x city list with ready paths for your pages", combos.total > 5000 && combos.items[0].path === `/jobs/india/${combos.items[0].citySlug}/${combos.items[0].titleSlug}` && combos.items.length === 5, JSON.stringify(combos.items[0]));
check("catalog/countries lists 25+ countries", (await get("/v1/catalog/countries")).body.total >= 25);
check("catalog/countries/AE/cities includes Dubai", (await get("/v1/catalog/countries/AE/cities")).body.cities?.some((c: any) => c.name === "Dubai"));
check("catalog/titles is searchable and paginated", (await get("/v1/catalog/titles?q=devops")).body.titles?.some((x: any) => x.slug === "devops-engineer") && (await get("/v1/catalog/titles?limit=10&page=2")).body.titles?.length === 10);
check("catalog/categories lists 15+ categories", (await get("/v1/catalog/categories")).body.categories?.length >= 15);
const idx = await get("/sitemap-index.xml?base=https://nvoidai.com&countries=IN,AE");
check("sitemap index: valid XML listing one sitemap per country", idx.status === 200 && /xml/.test(idx.headers.get("content-type") ?? "") && (idx.body.match(/<sitemap>/g) ?? []).length === 2 && idx.body.includes("https://nvoidai.com/sitemaps/IN-1.xml"), String(idx.body).slice(0, 300));
const sm = await get("/sitemaps/IN-1.xml?base=https://nvoidai.com");
const nUrls = (sm.body.match(/<url>/g) ?? []).length;
check("sitemap: one URL per title x city, absolute, with lastmod, under the 50,000 limit", nUrls === combos.total && nUrls < 50_000 && sm.body.includes("<loc>https://nvoidai.com/jobs/india/delhi/software-developer</loc>") && /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(sm.body), `${nUrls}`);
const evil = await get("/sitemaps/AE-1.xml?base=javascript:alert(1)&template=/x/{title}%26%3Cscript%3E");
check("sitemap: hostile base/template ignored, safe defaults used", evil.status === 200 && !/javascript:/.test(evil.body) && !/<script/i.test(evil.body) && evil.body.includes("https://nvoidai.com/jobs/"));
check("sitemap: unknown country -> 404", (await get("/sitemaps/ZZ-1.xml")).status === 404);

// ------------------------------------------------------------------ 9. errors, auth, storage
const bad = await get("/v1/jobs?city=Noida");
check("missing title -> 400 with a clear JSON error", bad.status === 400 && bad.body.error.code === "title_required");
config.apiKey = "secret";
check("API key: required when configured (header or ?key=), health stays open", (await get("/v1/jobs?title=x")).status === 401 && (await get("/v1/jobs?title=nodejs%20developer&country=IN", { "x-api-key": "secret" })).status === 200 && (await get("/v1/jobs?title=nodejs%20developer&country=IN&key=secret")).status === 200 && (await get("/health")).status === 200);
config.apiKey = "";
check("no sockets: /ws does not exist and 'ws' is not a dependency", (await get("/ws")).status === 404 && !("ws" in JSON.parse(readFileSync("package.json", "utf8")).dependencies));
check("no local storage: in-memory index only, no database file anywhere", config.dbPath === ":memory:" && !readdirSync(".").some((f) => /\.(db|sqlite)/.test(f)) && !existsSync("data/boards.json"));

// ------------------------------------------------------------------ 10. stale-if-error
clearCache(); clearFeedCache();
config.cacheTtlMs = 1;
const warm = (await get("/v1/jobs?title=plumber&country=DE&city=Berlin")).body;
Object.keys(mockUrls).forEach((k) => (config.urls[k] = "http://127.0.0.1:1/dead?q={q}&page={page}&area={area}&tag={q}"));
clearFeedCache();
await new Promise((r) => setTimeout(r, 20));
const stale = (await get("/v1/jobs?title=plumber&country=DE&city=Berlin")).body;
check("every source down: the last good result is served (stale=true), never an error page", warm.total > 0 && stale.total === warm.total && stale.meta.stale === true && stale.meta.notes.some((n: string) => /last good/.test(n)), JSON.stringify([warm.total, stale.total, stale.meta.stale]));
config.cacheTtlMs = 600_000; U(mockUrls);

// ------------------------------------------------------------------ 11. optional company-board list (companies only, no jobs)
const tmp = mkdtempSync(path.join(os.tmpdir(), "boards-"));
const file = path.join(tmp, "boards.json");
writeFileSync(file, JSON.stringify([{ name: "Acme", atsType: "greenhouse", atsToken: "acme", locations: ["Noida"] }, { name: "Site Co", careersUrl: "https://siteco.test/careers" }]));
check("board registry: loads a list of companies; saving writes companies only (no jobs)", loadRegistry(file) === 2 && saveRegistry(path.join(tmp, "out.json")) >= 2 && !/Node\.js Developer/.test(readFileSync(path.join(tmp, "out.json"), "utf8")));

server.close(); mock.close();
console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failed ? 1 : 0);
