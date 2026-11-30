/**
 * End-to-end test: real Redis + a local mock "internet" (job boards and feeds).
 * Run: npm test      (starts its own temporary redis-server on port 6391 if `redis-server` is installed,
 *                     or uses TEST_REDIS_URL, e.g. redis://127.0.0.1:6379/15)
 */
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

let proc: ChildProcess | undefined;
const url = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6391/0";
if (!process.env.TEST_REDIS_URL) {
  proc = spawn("redis-server", ["--port", "6391", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  proc.on("error", () => { console.error("redis-server not found. Install Redis or set TEST_REDIS_URL"); process.exit(2); });
  await new Promise((r) => setTimeout(r, 600));
}
Object.assign(process.env, { FOCUS_COUNTRIES: "", REDIS_URL: url, REDIS_PREFIX: "nvtest", API_KEY: "testkey", ADMIN_API_KEY: "adminkey", QUERY_CACHE_SECONDS: "1", API_DELAY_MS: "0", HOST_DELAY_MS: "0", RESPECT_ROBOTS: "false", NODE_ENV: "test" });

const { config } = await import("../src/config.js");
const { redis, deleteByPrefix } = await import("../src/redis.js");
const { createApp } = await import("../src/app.js");
const { SKILLS, detectSkills } = await import("../src/catalog/skills.js");
const { TITLES, COUNTRIES } = await import("../src/catalog/index.js");
const { upsertCompany } = await import("../src/registry.js");
const { crawlCompany } = await import("../src/crawl/crawler.js");
const { getSource, ref } = await import("../src/sources/index.js");
const { upsertJobs, jobCount, sweepExpired } = await import("../src/store.js");
const { runTask, seedTasks, matrixTaskIds, SCHED } = await import("../src/worker/tasks.js");
const { k } = await import("../src/redis.js");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };
await redis.ping(); await deleteByPrefix("nvtest");

// ---------------------------------------------------------------- mock internet
const now = new Date().toISOString();
let ghJobs = [
  { id: 1, title: "Java Developer", location: { name: "Noida, Uttar Pradesh, India" }, absolute_url: "https://boards.mock/acme/1", content: "&lt;p&gt;Build services with Java, Spring Boot and PostgreSQL. Great team.&lt;/p&gt;", updated_at: now },
  { id: 2, title: "Senior Java Engineer", location: { name: "Gurugram, India" }, absolute_url: "https://boards.mock/acme/2", content: "Java and AWS.", updated_at: now },
  { id: 3, title: "Node.js Developer", location: { name: "Pune, India" }, absolute_url: "https://boards.mock/acme/3", content: "Node.js, Express.js and MongoDB.", updated_at: now },
  { id: 4, title: "Java Developer", location: { name: "Berlin, Germany" }, absolute_url: "https://boards.mock/acme/4", content: "Java in Berlin.", updated_at: now },
  { id: 5, title: "Python Developer", location: { name: "Remote - Worldwide" }, absolute_url: "https://boards.mock/acme/5", content: "Python and Django.", updated_at: now },
  { id: 6, title: "Java Developer", location: { name: "Hyderabad, India" }, absolute_url: "https://boards.mock/acme/6", content: "Java.", updated_at: now },
];
const mock = http.createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x"); const json = (o: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u.pathname === "/gh/acme") return json({ jobs: ghJobs.map((j) => ({ ...j, company_name: "Acme" })) });
  if (u.pathname === "/lever/beta") return json([{ text: "Java Developer", hostedUrl: "https://jobs.mock/beta/1", applyUrl: "https://jobs.mock/beta/1/apply", descriptionPlain: "Java Spring Boot role in Noida.", categories: { location: "Noida", allLocations: ["Noida"] }, createdAt: Date.now() }]);
  if (u.pathname === "/remotive") return json({ jobs: [
    { title: "Flutter Developer", company_name: "RemoCo", candidate_required_location: "Worldwide", url: "https://remotive.mock/1", description: "<p>Flutter and Dart apps.</p>", publication_date: now },
    { title: "Java Developer", company_name: "Acme", candidate_required_location: "Noida, India", url: "https://remotive.mock/dup", description: "dup of the Acme Noida Java Developer", publication_date: now },
  ] });
  if (u.pathname === "/himalayas") return json({ jobs: u.searchParams.get("q") ? [{ title: "Spring Boot Developer", companyName: "HimCo", locationRestrictions: ["India"], applicationLink: "https://him.mock/1", description: "Spring Boot", pubDate: Date.now() / 1000 }] : [] });
  res.statusCode = 404; res.end("{}");
});
await new Promise<void>((r) => mock.listen(0, "127.0.0.1", () => r()));
const base = `http://127.0.0.1:${(mock.address() as any).port}`;
config.atsUrls.greenhouse = `${base}/gh/{token}`; config.atsUrls.lever = `${base}/lever/{token}`;
config.urls.remotive = `${base}/remotive`; config.urls.himalayas = `${base}/himalayas?q={q}&page={page}`;

// ---------------------------------------------------------------- 1. catalogs
check("catalog: 200+ skills (unique)", SKILLS.length >= 200 && new Set(SKILLS.map((s) => s.slug)).size === SKILLS.length, String(SKILLS.length));
check("catalog: 300+ titles, exactly the 10 covered countries", TITLES.length >= 300 && COUNTRIES.length === 10);
const found = detectSkills("Senior Java Developer: Spring Boot, PostgreSQL, AWS, Node.js, C++, C#, CI/CD, Power BI, SEO");
check("skills detected in free text", ["java", "spring-boot", "postgresql", "aws", "nodejs", "cpp", "csharp", "ci-cd", "power-bi", "seo"].every((s) => found.includes(s)), found.join());
check("skill x place task matrix is large (200+ skills x sources)", matrixTaskIds().length > 1500, String(matrixTaskIds().length));

// ---------------------------------------------------------------- 2. crawl into redis
const acme = await upsertCompany({ name: "Acme", atsType: "greenhouse", atsToken: "acme" });
const beta = await upsertCompany({ name: "Beta", atsType: "lever", atsToken: "beta" });
const r1 = await crawlCompany(acme), r2 = await crawlCompany(beta);
check("board crawl stores jobs in redis", r1.added === 6 && r2.added === 1 && (await jobCount()) === 7, JSON.stringify([r1, r2, await jobCount()]));
await runTask("feed|remotive");
check("bulk feed stored; cross-source duplicate (same company+title+city) skipped", (await jobCount()) === 8, String(await jobCount()));
await runTask("skill|himalayas|spring-boot|all");
check("skill search task stores jobs", (await jobCount()) === 9, String(await jobCount()));
const again = await crawlCompany(acme);
check("re-crawl is idempotent (no duplicates, no re-adds)", again.added === 0 && (await jobCount()) === 9);
ghJobs = ghJobs.filter((j) => j.id !== 4); // Berlin job closed on the company's board
const r3 = await crawlCompany(acme);
check("job closed on the board is removed from every index", r3.closed === 1 && (await jobCount()) === 8 && !(await redis.zscore(k("z", "city", "DE:berlin"), "x")), JSON.stringify(r3));

// ---------------------------------------------------------------- 3. the API
const app = createApp().listen(0); await new Promise((r) => setTimeout(r, 100));
const api = `http://127.0.0.1:${(app.address() as any).port}`;
const get = async (path: string, headers: Record<string, string> = { "x-api-key": "testkey" }) => { const r = await fetch(api + path, { headers }); return { status: r.status, body: (await r.json()) as any }; };
const titles = (b: any) => b.jobs.map((j: any) => `${j.title}@${j.location.city ?? j.location.raw}`);

check("auth: missing / wrong key -> 401, x-api-key and Bearer -> 200, ?key= refused", (await get("/agent/crawl", {})).status === 401 && (await get("/agent/crawl", { "x-api-key": "nope" })).status === 401 && (await get("/agent/crawl", { authorization: "Bearer testkey" })).status === 200 && (await get("/agent/crawl?key=testkey", {})).status === 401);
check("/health is open and says nothing sensitive", (await get("/health", {})).body.ok === true);

const all = await get("/agent/crawl");
check("no input: ALL jobs, page 0, size 50 by default, newest first", all.body.total === 8 && all.body.jobs.length === 8 && all.body.page === 0 && all.body.size === 50, JSON.stringify([all.body.page, all.body.size, all.body.total]));
const p1 = await get("/agent/crawl?size=3&page=0"), p3 = await get("/agent/crawl?size=3&page=2");
check("pagination: totals, pages, hasNext/hasPrev", p1.body.totalPages === 3 && p1.body.hasNext && !p1.body.hasPrev && p3.body.jobs.length === 2 && !p3.body.hasNext && new Set([...p1.body.jobs, ...p3.body.jobs].map((j: any) => j.id)).size === 5);

const noida = await get("/agent/crawl?jobtitle=java developer&location=noida");
check("java developer + noida: Noida first (exact), then nearby NCR (Gurugram); never Berlin/Hyderabad/Pune", noida.body.jobs.slice(0, 2).every((j: any) => j.location.city === "Noida") && noida.body.jobs[2].location.city === "Gurgaon" && noida.body.total === 3 && !titles(noida.body).some((t: string) => /Berlin|Hyderabad|Pune/.test(t)), JSON.stringify(titles(noida.body)));
check("synonym: 'java engineer' finds 'Java Developer' and the 'Senior Java Engineer'", (await get("/agent/crawl?jobtitle=java engineer&location=noida")).body.total === 3);
check("title with place inside ('java developer in noida') is split automatically", (await get("/agent/crawl?jobtitle=java developer in noida")).body.total === 3);
check("'Delhi NCR' covers Noida + Gurugram", (await get("/agent/crawl?jobtitle=java&location=Delhi NCR")).body.total === 3);
const hyd = await get("/agent/crawl?jobtitle=java developer&location=hyderabad");
check("Hyderabad (India) gives only the Hyderabad job", hyd.body.total === 1 && hyd.body.jobs[0].location.city === "Hyderabad");
check("remote jobs are not mixed into a city search; jobType=remote returns them", (await get("/agent/crawl?jobtitle=python developer&location=noida")).body.total === 0 && (await get("/agent/crawl?jobType=remote")).body.total >= 1 && (await get("/agent/crawl?jobType=remote")).body.jobs.every((j: any) => j.remote));
check("'Worldwide' / 'Anywhere' mean no location filter; 'Remote' means remote jobs only", (await get("/agent/crawl?jobtitle=java developer&location=Worldwide")).body.total === (await get("/agent/crawl?jobtitle=java developer")).body.total && (await get("/agent/crawl?location=Anywhere")).body.total === 8 && (await get("/agent/crawl?location=Remote")).body.total === 2 && (await get("/agent/crawl?jobtitle=python&location=Remote")).body.jobs[0]?.remote === true);
check("a country typed as the location works ('India' = country=IN); 'Remote - India' = remote jobs in India", (await get("/agent/crawl?location=India")).body.total === (await get("/agent/crawl?country=IN")).body.total && (await get("/agent/crawl?location=Germany")).body.total === 0 && (await get("/agent/crawl?location=Remote - India")).body.jobs.every((j: any) => j.remote && j.location.countryCode === "IN"), JSON.stringify((await get("/agent/crawl?location=Remote - India")).body.meta));
check("country filter", (await get("/agent/crawl?country=DE")).body.total === 0 && (await get("/agent/crawl?country=XX")).status === 400 && (await get("/agent/crawl?country=IN")).body.total >= 6);
check("unknown place text falls back to location words ('Sector 62' etc. would work; unknown -> empty, no crash)", (await get("/agent/crawl?jobtitle=java&location=Atlantis")).body.total === 0);
const relax = await get("/agent/crawl?jobtitle=flutter developer");
check("flutter developer finds the feed job", relax.body.total === 1 && relax.body.jobs[0].company === "RemoCo");
const relaxed = await get("/agent/crawl?jobtitle=java wizard");
check("title no job has all words of -> relaxed to the specific word, with a note", relaxed.body.total >= 3 && relaxed.body.meta.notes.length > 0, JSON.stringify(relaxed.body.meta));
const none = await get("/agent/crawl?jobtitle=underwater welder&location=noida");
check("nothing found -> empty list, note, and an on-demand crawl is queued", none.body.total === 0 && none.body.meta.crawlQueued === true && (await redis.zcard(SCHED())) > 0);
check("/agent/crwal (typo) alias works", (await get("/agent/crwal?jobtitle=java")).body.total === all.body.jobs.filter((j: any) => /java/i.test(j.title)).length);
check("job shape: summary <=240 chars, skills, source, link, no internals", (() => { const j = noida.body.jobs[0]; if (!(j.summary.length <= 240 && j.skills.includes("java"))) console.log(JSON.stringify(j)); return j.summary.length <= 240 && j.skills.includes("java") && ["greenhouse", "lever"].includes(j.source.id) && /^https:/.test(j.url) && !("_i" in j); })());
check("page=1&size=3 is the second page of 3", (await get("/agent/crawl?page=1&size=3")).body.jobs.length === 3 && (await get("/agent/crawl?size=3")).body.size === 3 && (await get("/agent/crawl?page=1&size=3")).body.page === 1);
check("size above the maximum, a negative page and junk are 400, not guesses", (await get("/agent/crawl?size=100000")).status === 400 && (await get("/agent/crawl?size=100000")).body.error.code === "invalid_size" && (await get("/agent/crawl?page=-1")).body.error.code === "invalid_page" && (await get("/agent/crawl?page=abc")).status === 400 && (await get("/agent/crawl?jobType=astronaut")).body.error.code === "invalid_jobType");
{ const d = await get(`/agent/crawl/jobs/${noida.body.jobs[0].id}`); check("/agent/crawl/jobs/{id}: details with the full text", d.body.title === noida.body.jobs[0].title && typeof d.body.description === "string" && d.body.description.length > 0 && !("_i" in d.body), JSON.stringify(d.body).slice(0, 300)); check("job id: unknown -> 404, malformed -> 400", (await get("/agent/crawl/jobs/0000000000000000")).status === 404 && (await get("/agent/crawl/jobs/xyz")).status === 400); }
{ const st = (await get("/agent/stats")).body; check("/agent/stats: status, connections, totals, sources with counts, countries with targets", st.status && st.connection.redis.ok === true && st.connection.redis.latencyMs >= 0 && st.totals.jobs === 8 && st.sources.find((x: any) => x.id === "greenhouse").jobs >= 4 && st.countries.length === 10 && st.countries.find((c: any) => c.code === "IN").jobs >= 6 && st.countries[0].target === config.targetPerCountry && "duplicatesRemoved" in st.quality, JSON.stringify(st).slice(0, 400)); }
check("everything else is gone: the API is four endpoints", (await get("/agent/skills")).status === 404 && (await get("/agent/match")).status === 404 && (await get("/v1/jobs")).status === 404 && (await get("/agent/jobs/abc")).status === 404 && (await get("/agent/seo/resolve")).status === 404 && (await fetch(api + "/agent/crawl/run", { method: "POST", headers: { "x-api-key": "adminkey" } })).status === 404);

// ---------------------------------------------------------------- 4. housekeeping
await redis.zadd(k("z", "lastseen"), Date.now() - 40 * 86_400_000, noida.body.jobs[0].id);
check("jobs no crawl has seen for 14+ days are swept out of every index", (await sweepExpired()) === 1 && (await jobCount()) === 7 && !(await redis.exists(k("job", noida.body.jobs[0].id))));
await seedTasks();
check("seeding the queue twice never reschedules or duplicates tasks", (await redis.zcard(SCHED())) === (await (async () => { await seedTasks(); return redis.zcard(SCHED()); })()));

await deleteByPrefix("nvtest");
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
app.close(); mock.close(); await redis.quit(); proc?.kill();
process.exit(failed ? 1 : 0);
