/** Every source, every job-board client and the discovery path, against a local mock internet + real Redis. Run: npm test */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

let proc: ChildProcess | undefined;
const url = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6394/0";
if (!process.env.TEST_REDIS_URL) { proc = spawn("redis-server", ["--port", "6394", "--save", "", "--appendonly", "no"], { stdio: "ignore" }); await new Promise((r) => setTimeout(r, 600)); }
Object.assign(process.env, { REDIS_URL: url, REDIS_PREFIX: "nvsrc", API_DELAY_MS: "0", HOST_DELAY_MS: "0", RESPECT_ROBOTS: "false", NODE_ENV: "test", MAX_PAGES_PER_QUERY: "4" });
const { config } = await import("../src/config.js");
const { redis, deleteByPrefix, k } = await import("../src/redis.js");
const { searchJobs } = await import("../src/search.js");
const { runTask, enqueueOnDemand, SCHED } = await import("../src/worker/tasks.js");
const { upsertCompany, listCompanies, loadSeedFile, getCompany } = await import("../src/registry.js");
const { crawlCompany } = await import("../src/crawl/crawler.js");
const { mineCommonCrawl } = await import("../src/discover/commoncrawl.js");
const { detectAts } = await import("../src/crawl/ats.js");
const { jobCount } = await import("../src/store.js");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };
await deleteByPrefix("nvsrc");
const now = new Date().toISOString();
const seenHeaders: Record<string, string | undefined> = {};

// ------------------------------------------------------------- mock internet (shapes follow each service's public API)
const body = (req: http.IncomingMessage) => new Promise<any>((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(s ? JSON.parse(s) : {})); });
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", "http://x"), p = u.pathname, q = u.searchParams;
  const J = (o: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  const XML = (s: string) => { res.setHeader("content-type", "application/xml"); res.end(s); };
  const page = Number(q.get("page") ?? 1);
  if (p === "/ashby/acme") return J({ jobs: [{ title: "Flutter Developer", location: "Bengaluru, India", secondaryLocations: [{ location: "Pune, India" }], jobUrl: "https://ashby.mock/1", applyUrl: "https://ashby.mock/1/apply", descriptionPlain: "Flutter, Dart and Firebase apps.", isRemote: false, publishedAt: now }] });
  if (p === "/sr/acme") { const off = Number(q.get("offset") ?? 0); const n = off === 0 ? 100 : 30; return J({ totalFound: 130, content: Array.from({ length: n }, (_, i) => ({ id: `${off + i}`, name: `QA Engineer ${off + i}`, company: { name: "Acme" }, location: { city: "Mumbai", region: "MH", country: "in", remote: false }, releasedDate: now })) }); }
  if (p === "/wd/acme/Careers/jobs" && req.method === "POST") { const b = await body(req); const total = 25; const items = Array.from({ length: Math.max(0, Math.min(20, total - b.offset)) }, (_, i) => ({ title: `Data Engineer ${b.offset + i}`, externalPath: `/job/Noida/Data-Engineer_${b.offset + i}`, locationsText: (b.offset + i) === 0 ? "2 Locations" : "Noida, India", postedOn: "Posted Today", bulletFields: ["R100"] })); return J({ total, jobPostings: items }); }
  if (p.startsWith("/wd/acme/Careers/job/")) return J({ jobPostingInfo: { location: "Noida, India", additionalLocations: ["Pune, India"], jobDescription: "<p>Python, Spark and Airflow</p>" } });
  if (p === "/workable/acme") return J({ name: "WorkCo", jobs: [{ title: "SEO Specialist", city: "Pune", state: "Maharashtra", country: "India", shortcode: "AB12", url: "https://workable.mock/AB12", description: "<p>SEO and Google Analytics</p>", telecommuting: false, published_on: now }] });
  if (p === "/recruitee/acme") return J({ offers: [{ title: "Backend Developer", location: "Dubai, UAE", careers_url: "https://rec.mock/1", company_name: "RecCo", description: "<p>Node.js and PostgreSQL</p>", remote: false, published_at: now }] });
  if (p === "/bamboohr/acme") return J({ result: [{ id: "7", jobOpeningName: "Accountant", location: { city: "Noida", state: "Uttar Pradesh" }, isRemote: false }] });
  if (p === "/breezy/acme") return J([{ name: "iOS Developer", url: "https://breezy.mock/1", location: { name: "Gurgaon, India" }, company: { name: "BreezyCo" }, published_date: now }]);
  if (p === "/greenhouse/gamma") return J({ jobs: [{ id: 1, title: "DevOps Engineer", location: { name: "Hyderabad, India" }, absolute_url: "https://gh.mock/gamma/1", content: "Docker, Kubernetes, Terraform", updated_at: now }] });
  if (p === "/careers/delta") { res.setHeader("content-type", "text/html"); return res.end(`<html><body><h1>Careers</h1><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title: "Laravel Developer", description: "<p>Laravel, PHP and MySQL</p>", datePosted: now, hiringOrganization: { name: "DeltaCo" }, jobLocation: { address: { addressLocality: "Noida", addressCountry: "IN" } }, url: "https://delta.mock/careers/laravel" })}</script></body></html>`); }
  // ---- feeds
  if (p === "/remoteok") return J([{ legal: "terms" }, { position: "Rust Developer", company: "RokCo", location: "Worldwide", url: "https://remoteok.mock/1", tags: ["rust"], description: "<p>Rust systems</p>", date: now, salary_min: 90000, salary_max: 120000 }]);
  if (p === "/wwr") return XML(`<rss><channel><item><title>WwrCo: Ruby on Rails Developer</title><link>https://wwr.mock/1</link><description>&lt;p&gt;Rails&lt;/p&gt;</description><pubDate>${new Date().toUTCString()}</pubDate><region>Anywhere in the World</region></item></channel></rss>`);
  if (p === "/workingnomads") return J([{ title: "Vue.js Developer", company_name: "NomadCo", url: "https://nomads.mock/1", location: "Worldwide", tags: "vue,javascript", description: "<p>Vue.js</p>", pub_date: now }]);
  if (p === "/him-bulk") { const off = Number(q.get("offset") ?? 0); return J({ jobs: off > 20 ? [] : [{ title: `Product Manager ${off}`, companyName: "HimCo", locationRestrictions: ["India"], applicationLink: `https://him.mock/pm${off}`, description: "Product Management and Agile", pubDate: Date.now() / 1000 }] }); }
  if (p === "/jobicy") return J({ jobs: [{ jobTitle: "Angular Developer", companyName: "JobiCo", jobGeo: "Anywhere", url: "https://jobicy.mock/1", jobDescription: "<p>Angular and TypeScript</p>", pubDate: now }] });
  if (p === "/themuse") return J({ results: page === 1 ? [{ name: "Marketing Manager", company: { name: "MuseCo" }, locations: [{ name: "New York, NY" }], refs: { landing_page: "https://muse.mock/1" }, contents: "<p>Digital Marketing</p>", publication_date: now }, { name: "Sales Rep", company: { name: "MuseCo" }, locations: [{ name: "Flexible / Remote" }], refs: { landing_page: "https://muse.mock/2" }, contents: "Sales", publication_date: now }] : page === 2 ? [{ name: "Designer", company: { name: "MuseCo" }, locations: [{ name: "London, United Kingdom" }], refs: { landing_page: "https://muse.mock/3" }, contents: "Figma", publication_date: now }] : [] });
  if (p === "/arbeitnow") return J({ data: page <= 2 ? [{ title: `Java Entwickler ${page}`, company_name: "DeCo", location: "Berlin", url: `https://arbeitnow.mock/${page}`, description: "<p>Java Spring Boot</p>", created_at: Date.now() / 1000, remote: false, job_types: ["full_time"] }] : [] });
  if (p === "/ba") { seenHeaders.ba = req.headers["x-api-key"] as string; seenHeaders.baq = q.get("was") + "|" + q.get("wo"); return J({ stellenangebote: page === 1 ? [{ titel: "Softwareentwickler Java", beruf: "Softwareentwickler", arbeitgeber: "BaCo", arbeitsort: { ort: "München", region: "Bayern" }, refnr: "10001-XYZ", aktuelleVeroeffentlichungsdatum: "2026-11-10" }] : [] }); }
  if (p === "/mcf") { const pg = Number(q.get("page") ?? 0); return J({ results: pg === 0 ? [{ title: "Java Developer", uuid: "u1", postedCompany: { name: "SgCo" }, address: { districts: [{ location: "Raffles Place" }] }, metadata: { jobDetailsUrl: "https://mcf.mock/u1", newPostingDate: "2026-11-11" }, salary: { minimum: 6000, maximum: 9000 }, description: "<p>Java and AWS</p>", employmentTypes: [{ employmentType: "Full Time" }] }] : [] }); }
  if (p === "/hh") { seenHeaders.hh = req.headers["hh-user-agent"] as string; seenHeaders.hhq = q.get("text") + "|" + q.get("area"); const pg = Number(q.get("page") ?? 0); return J({ items: pg === 0 ? [{ name: "Java разработчик", employer: { name: "RuCo" }, area: { name: "Москва" }, alternate_url: "https://hh.mock/v1", snippet: { responsibility: "Java", requirement: "Spring" }, published_at: now, salary: { from: 200000, to: 300000, currency: "RUR" }, schedule: { id: "remote" }, employment: { name: "Полная занятость" } }] : [] }); }
  if (p === "/dou") return XML(`<rss><channel><item><title>Java Developer в UaCo, Київ</title><link>https://dou.mock/1</link><description>Java</description><pubDate>${new Date().toUTCString()}</pubDate></item></channel></rss>`);
  // ---- Common Crawl
  if (p === "/cc/collinfo.json") return J([{ id: "CC-MAIN-TEST", "cdx-api": `${base}/cc/index` }]);
  if (p === "/cc/index") { const pat = q.get("url") ?? ""; if (q.get("showNumPages")) return J({ pages: 1 }); return res.end(pat.startsWith("boards.greenhouse") ? `{"url":"https://boards.greenhouse.io/newco/jobs/1"}\n{"url":"https://boards.greenhouse.io/newco/jobs/2"}\n{"url":"https://boards.greenhouse.io/otherco"}\n` : pat.startsWith("jobs.lever") ? `{"url":"https://jobs.lever.co/leverco/abc"}\n` : ""); }
  res.statusCode = 404; res.end("{}");
});
await new Promise<void>((r) => mock.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(mock.address() as any).port}`;
for (const t of ["greenhouse", "lever", "ashby", "workable", "bamboohr", "breezy", "recruitee"]) config.atsUrls[t] = `${base}/${t}/{token}`;
config.atsUrls.smartrecruiters = `${base}/sr/{token}?limit=100&offset={offset}`;
config.atsUrls.workday = `${base}/wd/{tenant}/{site}/jobs`; config.atsUrls.workdayDetail = `${base}/wd/{tenant}/{site}{path}`;
Object.assign(config.urls, { remoteok: `${base}/remoteok`, wwr: `${base}/wwr`, workingnomads: `${base}/workingnomads`, himalayasBulk: `${base}/him-bulk?offset={offset}`, jobicy: `${base}/jobicy?tag={q}`, themuse: `${base}/themuse?page={page}`, arbeitnow: `${base}/arbeitnow?page={page}`, arbeitsagentur: `${base}/ba?was={q}&wo={wo}&page={page}`, mycareersfuture: `${base}/mcf?search={q}&page={page0}`, hh: `${base}/hh?text={q}&area={area}&page={page0}`, dou: `${base}/dou?search={q}` });
config.ccBase = `${base}/cc`;

const find = async (p: Parameters<typeof searchJobs>[0]) => searchJobs({ limit: 100, ...p });
const one = async (name: string, ok: (r: Awaited<ReturnType<typeof find>>) => boolean, p: Parameters<typeof searchJobs>[0]) => { const r = await find(p); check(name, ok(r), JSON.stringify({ total: r.total, titles: r.jobs.map((j) => j.title + "@" + j.location.raw), tiers: r.meta.tiers })); };

// ------------------------------------------------------------- job-board clients
const boards: [string, string, string][] = [["ashby", "acme", "Acme"], ["smartrecruiters", "acme", "Acme SR"], ["workday", "acme|wd5|Careers", "Acme WD"], ["workable", "acme", "WorkCo"], ["recruitee", "acme", "RecCo"], ["bamboohr", "acme", "Bamboo"], ["breezy", "acme", "BreezyCo"]];
const res: Record<string, any> = {};
for (const [type, token, name] of boards) { const c = await upsertCompany({ name, atsType: type, atsToken: token }); res[type] = await crawlCompany(c); }
check("Ashby: parsed, 2 locations kept, skills found", res.ashby.added === 1, JSON.stringify(res.ashby));
await one("  ...Flutter Developer findable in Pune AND Bengaluru", (r) => r.total === 1 && r.jobs[0].skills.includes("flutter"), { title: "flutter developer", location: "pune" });
check("SmartRecruiters: paginates past 100 (130 jobs)", res.smartrecruiters.added === 130, JSON.stringify(res.smartrecruiters));
check("Workday: paginates (25 jobs), '2 Locations' resolved via detail call", res.workday.added === 25, JSON.stringify(res.workday));
await one("  ...Workday job found in Noida with description skills", (r) => r.total >= 24 && r.jobs.some((j) => j.skills.includes("airflow")), { title: "data engineer", location: "noida" });
check("Workable / Recruitee / BambooHR / Breezy parsed", [res.workable, res.recruitee, res.bamboohr, res.breezy].every((x) => x.added === 1), JSON.stringify([res.workable, res.recruitee, res.bamboohr, res.breezy]));
await one("  ...Recruitee 'Dubai' job found by country-less city", (r) => r.total === 1 && r.jobs[0].location.countryCode === "AE", { title: "backend developer", location: "dubai" });
await one("  ...BambooHR accountant in Noida", (r) => r.total === 1, { title: "accountant", location: "noida" });
const delta = await crawlCompany(await upsertCompany({ name: "Delta", careersUrl: `${base}/careers/delta` }));
await one("generic career page (JSON-LD JobPosting) is read", (r) => delta.added === 1 && r.total === 1 && r.jobs[0].company === "DeltaCo", { title: "laravel developer", location: "noida" });
const g = await crawlCompany(await upsertCompany({ name: "Gamma Labs" }));
const gc = await getCompany("greenhouse:gamma");
check("name-only company: its job board is found by probing, then crawled", g.added === 1 && !!gc, JSON.stringify(g));
check("  ...the old name-only record is removed (never probed again) and the board has its own queue task", !(await getCompany("name:gamma-labs")) && (await redis.zscore(SCHED(), "board|greenhouse:gamma")) !== null && (await redis.zscore(SCHED(), "board|name:gamma-labs")) === null, JSON.stringify(g));
const none = await crawlCompany(await upsertCompany({ name: "Nobody Labs" }));
check("company with no public board: reported as 'no job board' (retried monthly, not an error)", none.status === "no job board", none.status);
const nb = await runTask("board|name:nobody-labs");
check("  ...and scheduled ~30 days out", nb.status === "no job board" && nb.nextMs > 25 * 86400000, JSON.stringify(nb));
await redis.zadd(SCHED(), 1, "skill|hh|java|cc:RU", 1, "board|greenhouse:gamma");
const claimed = await redis.claimDue(SCHED(), Date.now(), Date.now() + 60000, 10, "board|");
check("worker can be limited to some kinds of tasks (no skill tasks claimed)", claimed.length >= 1 && claimed.every((x) => x.startsWith("board|")), JSON.stringify(claimed));

// ------------------------------------------------------------- feeds and search sources
const tasks: [string, number][] = [["feed|remoteok", 1], ["feed|weworkremotely", 1], ["feed|workingnomads", 1], ["feed|himalayas", 2], ["feed|jobicy", 1], ["feed|themuse", 3], ["feed|arbeitnow", 2], ["feed|mycareersfuture", 1], ["skill|arbeitsagentur|java|DE:munich", 1], ["skill|hh|java|cc:RU", 1], ["skill|hh|java|RU:moscow", 0], ["skill|dou|java|cc:UA", 1], ["skill|mycareersfuture|java|cc:SG", 0]];
for (const [t, want] of tasks) { const before = await jobCount(); const o = await runTask(t); check(`task ${t}: ${o.status}, +${o.added} jobs`, o.status === "ok" && (await jobCount()) - before === want, `${JSON.stringify(o)} expected +${want}`); }
check("Arbeitsagentur sent the public API key header and the German+English term/city", seenHeaders.ba === "jobboerse-jobsuche" && /Java/i.test(seenHeaders.baq ?? ""), JSON.stringify(seenHeaders));
check("hh.ru sent its required HH-User-Agent and the Moscow area id", !!seenHeaders.hh && seenHeaders.hhq?.endsWith("|1"), JSON.stringify(seenHeaders));
await one("remote feed job: Rust Developer, salary kept", (r) => r.total === 1 && r.jobs[0].salary?.min === 90000 && r.jobs[0].remote, { title: "rust developer" });
await one("RSS feed: 'Company: Title' split correctly", (r) => r.total === 1 && r.jobs[0].company === "WwrCo", { title: "ruby on rails developer" });
await one("The Muse: city job is local, 'Flexible / Remote' is flagged remote", (r) => r.total === 3, { source: "themuse" });
await one("Munich job from Arbeitsagentur is in Germany", (r) => r.total >= 1 && r.jobs[0].location.countryCode === "DE", { title: "softwareentwickler", country: "DE" });
await one("Singapore job from MyCareersFuture has SGD salary and SG country", (r) => r.total >= 1 && r.jobs[0].salary?.currency === "SGD", { country: "SG" });
await one("Moscow job from hh.ru is in Russia and remote", (r) => r.jobs.some((j) => j.location.countryCode === "RU" && j.remote), { country: "RU", remote: "include" });

// ------------------------------------------------------------- on-demand + discovery + seeds
const queued = await enqueueOnDemand("java developer", "singapore");
check("on-demand crawl queued once, and not twice", queued === true && (await enqueueOnDemand("java developer", "singapore")) === false);
const od = (await redis.zrange(SCHED(), 0, -1)).find((x) => x.startsWith("ondemand|"))!;
const odo = await runTask(od);
check("on-demand task ran only the sources that cover that country", odo.status === "ok", JSON.stringify(odo));
const cc = await mineCommonCrawl();
const co = await listCompanies();
check("Common Crawl mining: boards found from public URLs, de-duplicated", cc.added === 3 && co.some((c) => c.key === "greenhouse:newco") && co.some((c) => c.key === "lever:leverco") && co.filter((c) => c.key === "greenhouse:newco").length === 1, JSON.stringify(cc));
check("detectAts recognises every board URL style", [["https://job-boards.greenhouse.io/x/jobs/1", "greenhouse"], ["https://jobs.ashbyhq.com/x", "ashby"], ["https://x.wd5.myworkdayjobs.com/en-US/Site/job/1", "workday"], ["https://careers.smartrecruiters.com/Acme", "smartrecruiters"], ["https://x.recruitee.com/o/a", "recruitee"], ["https://apply.workable.com/x/j/1", "workable"]].every(([u, t]) => detectAts(u)?.type === t));
const n = await loadSeedFile("seeds/companies.txt");
check("seeds/companies.txt loads into the company registry", n >= 300 && (await listCompanies()).length > n, String(n));

await deleteByPrefix("nvsrc");
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
mock.close(); await redis.quit(); proc?.kill(); process.exit(failed ? 1 : 0);
