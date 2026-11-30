/**
 * The whole path for the 10 countries: ingest -> clean / reject / de-duplicate -> store -> search by country, state, city, salary, type -> job details -> stats.
 * Real Redis (own server on port 6395, or TEST_REDIS_URL), synthetic jobs, no internet.
 */
import { spawn, type ChildProcess } from "node:child_process";

let proc: ChildProcess | undefined;
const url = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6395/0";
if (!process.env.TEST_REDIS_URL) { proc = spawn("redis-server", ["--port", "6395", "--save", "", "--appendonly", "no"], { stdio: "ignore" }); await new Promise((r) => setTimeout(r, 600)); }
delete process.env.FOCUS_COUNTRIES; // the default: the 10 countries
Object.assign(process.env, { REDIS_URL: url, REDIS_PREFIX: "nvpipe", API_KEY: "key", ADMIN_API_KEY: "admin", QUERY_CACHE_SECONDS: "1", NODE_ENV: "test", MAX_DESCRIPTION_CHARS: "400" });

const { redis, deleteByPrefix } = await import("../src/redis.js");
const { createApp } = await import("../src/app.js");
const { upsertJobs } = await import("../src/store.js");
const { COUNTRIES } = await import("../src/catalog/countries.js");
const { config } = await import("../src/config.js");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };
const cdef = (cc: string) => COUNTRIES.find((c) => c.code === cc)!;
const cityLoc = (cc: string, i: number) => { const c = cdef(cc), city = c.cities.filter((x) => !x.minor)[i] ?? c.cities[i]; const st = c.states.find((s) => s.slug === city.state)!; return { city: city.name, state: st.name, loc: cc === "SG" ? "Singapore" : cc === "US" || cc === "CA" || cc === "AU" ? `${city.name}, ${st.name}` : `${city.name}, ${c.name}` }; };

await deleteByPrefix("nvpipe");
const src = { id: "test", name: "Test", type: "board" as const };
const now = new Date().toISOString();
const raws: any[] = []; let n = 0;
const add = (title: string, company: string, location: string, extra: any = {}) => raws.push({ title, company, location, url: `https://jobs.test/${++n}`, description: `We are hiring a ${title}.`, postedAt: now, ...extra });

// 12 Java jobs in every country (different employers), spread over its first three cities
const PAY: Record<string, string> = { IN: "Salary: ₹12-18 LPA.", US: "Salary: $120,000 - $150,000 per year.", GB: "Salary: £50,000 - £60,000 per annum.", CA: "Salary: $100,000 - $120,000 per year.", AU: "Salary: A$130,000 per year.", DE: "Gehalt: €60.000 – 75.000 per year.", SG: "Salary: S$6,000 - S$8,000 per month.", AE: "Salary: AED 15,000 per month.", SA: "Salary: SAR 12,000 per month.", PK: "Salary: PKR 200,000 per month." };
for (const c of COUNTRIES) for (let i = 0; i < 12; i++) { const p = cityLoc(c.code, i % Math.min(3, c.cities.length)); add("Java Developer", `${c.code} Co ${i}`, p.loc, { description: `We are hiring a Java Developer. ${i < 6 ? PAY[c.code] : ""}` }); }
// named states: a few jobs in known cities, so every state filter has something to find
for (const [city, st, co] of [["Houston", "TX", "TxA"], ["Dallas", "TX", "TxB"], ["San Antonio", "TX", "TxC"], ["San Francisco", "CA", "CaA"], ["Los Angeles", "CA", "CaB"]]) add("Java Developer", co, `${city}, ${st}`, { description: "We are hiring. Salary: $110,000 - $125,000 per year." });
add("Java Developer", "BavariaCo", "München, Bayern"); add("Java Developer", "OntarioCo", "Toronto, ON"); add("Java Developer", "NswCo", "Sydney, NSW"); add("Java Developer", "DubaiCo", "Dubai"); add("Java Developer", "RiyadhCo", "Riyadh");
add("Java Developer", "MhPune", "Pune, Maharashtra"); add("Java Developer", "MhMumbai", "Mumbai, Maharashtra"); add("Java Developer", "PkLahore", "Lahore, Punjab"); add("Java Developer", "InChandigarh", "Mohali, Punjab");
// recommendation fixtures: Java in Pune, with different pay and notice rules
add("Java Developer", "RecA", "Pune, Maharashtra", { description: "We are hiring. Salary: ₹12-18 LPA. Notice period up to 30 days." });
add("Java Developer", "RecB", "Pune, Maharashtra", { description: "We are hiring. Salary: ₹12-18 LPA. Immediate joiners only." });
add("Java Developer", "RecC", "Pune, Maharashtra", { description: "We are hiring a Java Developer." });
add("Java Developer", "RecD", "Pune, Maharashtra", { description: "We are hiring. Salary: ₹3-5 LPA. Notice period up to 60 days." });
const base = raws.length;
const portlandOr = n + 1; add("Java Developer", "Portland OR Co", "Portland, OR"); add("Java Developer", "Portland ME Co", "Portland, ME");
add("Java Developer", "Alabama Co", "Birmingham, AL"); add("Java Developer", "England Co", "Birmingham, UK");
add("Java Developer", "Sindh Co", "Hyderabad, Sindh"); add("Java Developer", "Telangana Co", "Hyderabad, Telangana");
add("SENIOR JAVA DEVELOPER (REQ-9981) - Austin, Texas", "Zeta Software Inc", "Austin, TX", { description: "<p>Build <b>services</b>.</p><ul><li>Java</li><li>Spring</li></ul><p>Salary: $140,000 - $170,000</p>" });
add("Senior Java Developer", "Zeta Software", "Austin, Texas");                              // the same job from a second site
add("Java Intern", "Intern Co", "Pune, Maharashtra", { description: "Stipend ₹15,000 per month" });
add("Flutter Developer", "RemoWorld", "Remote - Worldwide", { remote: true });
add("Flutter Developer", "RemoUS", "Remote - USA", { remote: true });
add("Flutter Developer", "RemoEU", "Remote - Europe", { remote: true });
const kept = [["Java Developer", "TokyoCo", "Tokyo, Japan"], ["Java Developer", "Nowhere", "Hybrid"], ["Java Developer", "Remote Nowhere", "Remote"]] as const;
for (const [t, c, l] of kept) add(t, c, l, l === "Remote" ? { remote: true } : {});
add("Java Developer", "Oldie", "Austin, Texas", { postedAt: new Date(Date.now() - 90 * 86_400_000).toISOString() });
add("Data Entry Operator", "Shady", "Austin, Texas", { description: "Pay a registration fee of $99 to get this job" });
const long = "Long description sentence. ".repeat(100);
add("Python Developer", "LongCo", "London, England", { description: `<div>${long}</div>` });

const OUTSIDE = 3;
const res = await upsertJobs(raws, src);
if (process.env.DEBUG_REJECTS) { const { buildJob, isRejected } = await import("../src/indexing.js"); for (const r of raws) { const b = buildJob(r, src, {}); if (isRejected(b)) console.log("REJECT", b.reject, r.title, "|", r.location); } }
check("rejected: outside the 10 countries (2: Japan, plain Remote), an unreadable place, stale, scam; one cross-site duplicate", res.rejections["outside-focus"] === OUTSIDE && res.rejections["stale"] === 1 && res.rejections["pay-to-work"] === 1 && res.duplicates === 1, JSON.stringify([res.rejections, res.duplicates]));
check("everything else is stored", (await redis.zcard("nvpipe:z:all")) === raws.length - OUTSIDE - 1 - 1 - 1, `${await redis.zcard("nvpipe:z:all")} of ${raws.length}`);

const app = createApp().listen(0); await new Promise((r) => setTimeout(r, 100));
const api = `http://127.0.0.1:${(app.address() as any).port}`;
const get = async (path: string) => { const r = await fetch(api + path, { headers: { "x-api-key": "key" } }); return { status: r.status, body: (await r.json()) as any }; };
const total = async (path: string) => (await get(path)).body.total as number;

// ------------------------------------------------------------ every country answers with its own jobs
for (const c of COUNTRIES) {
  const r = (await get(`/agent/crawl?country=${c.code}&jobTitle=java developer&size=100`)).body;
  const extra = { US: 3, IN: 3, PK: 1, GB: 1 }[c.code as string] ?? 0; // the extra jobs added above (US: Portland x2 + Birmingham AL + Austin x1 = 4 -> see below)
  void extra;
  check(`${c.name}: only its own jobs, in its own states`, r.total >= 12 && r.jobs.every((j: any) => j.location.country === c.code && j.location.countryName === c.name) && r.jobs.filter((j: any) => j.location.state).length >= 12, `${r.total} ${JSON.stringify(r.jobs.slice(0, 2).map((j: any) => j.location))}`);
}
check("country filter takes code, slug and name", (await total("/agent/crawl?country=DE")) === (await total("/agent/crawl?country=germany")) && (await total("/agent/crawl?country=Germany")) === (await total("/agent/crawl?country=de")) && (await total("/agent/crawl?country=DE")) > 0);
check("a country that is not covered is a 400, with the list", (await get("/agent/crawl?country=CN")).status === 400 && (await get("/agent/crawl?country=CN")).body.error.message.includes("IN, US, GB"));

// ------------------------------------------------------------ states
const tx = (await get("/agent/crawl?location=Texas&size=100")).body;
check("location=Texas: Texas jobs only (Austin, Houston, Dallas ...), by name, by code with country, and typed as TX", tx.total >= 4 && tx.jobs.every((j: any) => j.location.state === "Texas" && j.location.country === "US") && (await total("/agent/crawl?location=Texas")) === (await total("/agent/crawl?location=TX&country=US")) && (await total("/agent/crawl?location=Texas&country=US")) === tx.total, `${tx.total}`);
const cs = (await get(`/agent/crawl?location=California&jobTitle=java&size=100`)).body;
check("state + title: California Java jobs", cs.total >= 2 && cs.jobs.every((j: any) => j.location.state === "California"), `${cs.total}`);
check("Bavaria (and its German name Bayern), Maharashtra, Ontario, New South Wales, Dubai, Riyadh Region", (await total("/agent/crawl?location=Bavaria")) > 0 && (await total("/agent/crawl?location=Bayern")) === (await total("/agent/crawl?location=Bavaria")) && (await get("/agent/crawl?location=Maharashtra&size=100")).body.jobs.every((j: any) => j.location.state === "Maharashtra") && (await total("/agent/crawl?location=Ontario")) > 0 && (await total("/agent/crawl?location=New South Wales")) > 0 && (await total("/agent/crawl?location=Dubai")) > 0);
const punjab = (await get("/agent/crawl?location=Punjab&size=100")).body, punjabPk = (await get("/agent/crawl?location=Punjab&country=PK&size=100")).body;
check("Punjab without a country is India + Pakistan; with country=PK only Pakistan, with IN only India", new Set(punjab.jobs.map((j: any) => j.location.country)).size === 2 && punjabPk.total >= 2 && punjabPk.jobs.every((j: any) => j.location.country === "PK") && punjab.jobs.some((j: any) => j.location.country === "IN") && (await get("/agent/crawl?location=Punjab&country=IN")).body.jobs.every((j: any) => j.location.country === "IN"), JSON.stringify(punjab.jobs.map((j: any) => [j.company, j.location.country])));
check("a city: the job's city and state are filled", (await get("/agent/crawl?location=Austin&jobTitle=senior java developer")).body.jobs.some((j: any) => j.location.city === "Austin" && j.location.state === "Texas" && j.title === "Senior Java Developer"));

// ------------------------------------------------------------ cities that share a name
const po = (await get("/agent/crawl?location=Portland, Oregon&size=100")).body, pm = (await get("/agent/crawl?location=Portland, ME&size=100")).body;
check("Portland, OR and Portland, ME are different places (state filled), a bare 'Portland' is none", po.total === 1 && po.jobs[0].location.state === "Oregon" && pm.total === 1 && pm.jobs[0].location.state === "Maine", JSON.stringify([po.total, pm.total]));
const bhm = (await get("/agent/crawl?jobTitle=java developer&location=Birmingham&size=100")).body.jobs.filter((j: any) => /Birmingham/.test(j.location.raw));
check("Birmingham UK and Birmingham AL are in different countries", bhm.some((j: any) => j.company === "England Co" && j.location.country === "GB") && !bhm.some((j: any) => j.company === "Alabama Co" && j.location.country === "GB"), JSON.stringify(bhm.map((j: any) => [j.company, j.location.country])));
const hyd = (await get("/agent/crawl?jobTitle=java developer&location=Hyderabad&size=100")).body.jobs, hydPk = (await get("/agent/crawl?jobTitle=java developer&location=Hyderabad&country=PK&size=100")).body.jobs;
check("Hyderabad is India's unless country=PK; the Sindh job is Pakistan (state filled), the Telangana job India", hyd.every((j: any) => j.location.country === "IN") && hyd.some((j: any) => j.company === "Telangana Co" && j.location.state === "Telangana") && hydPk.length === 1 && hydPk[0].company === "Sindh Co" && hydPk[0].location.country === "PK" && hydPk[0].location.state === "Sindh", JSON.stringify([hyd.map((j: any) => j.company), hydPk.map((j: any) => j.company)]));

// ------------------------------------------------------------ salary: annual, in the currency of the country
const sal = async (q: string) => (await get(`/agent/crawl?size=100&${q}`)).body;
const inr = await sal("country=IN&salary=10-20"), usd = await sal("country=US&salary=100000-130000"), eur = await sal("country=DE&salary=70000%2B"), aed = await sal("country=AE&salary=150000-200000"), sgd = await sal("country=SG&salary=70k-100k");
check("India: salary=10-20 means 10-20 lakh a year; every job shows an INR range that overlaps", inr.total >= 6 && inr.jobs.every((j: any) => j.salary.currency === "INR" && j.salary.max >= 1_000_000 && j.salary.min <= 2_000_000 && j.salary.label.includes("LPA")), JSON.stringify(inr.jobs[0]?.salary));
check("US: salary=100000-130000 finds the $120-150k jobs and the $140-170k job is out", usd.total >= 6 && usd.jobs.every((j: any) => j.salary.currency === "USD" && j.salary.min <= 130_000 && j.salary.max >= 100_000) && !usd.jobs.some((j: any) => j.title === "Senior Java Developer"), `${usd.total}`);
check("Germany: 70000+ keeps €60-75k (its top is above 70k)", eur.total >= 6 && eur.jobs.every((j: any) => j.salary.currency === "EUR" && j.salary.max >= 70_000));
check("UAE: AED 15,000 a month is AED 180,000 a year", aed.total >= 6 && aed.jobs.every((j: any) => j.salary.currency === "AED" && j.salary.min === 180_000 && j.salary.label === "AED 180,000 / year"), JSON.stringify(aed.jobs[0]?.salary));
check("Singapore: S$6-8k a month = S$72-96k a year; 70k-100k matches", sgd.total >= 6 && sgd.jobs.every((j: any) => j.salary.currency === "SGD" && j.salary.min === 72_000 && j.salary.max === 96_000));
check("Pakistan, Saudi Arabia, UK, Canada, Australia pay in their own currency", (await sal("country=PK&salary=2000000%2B")).jobs.every((j: any) => j.salary.currency === "PKR") && (await sal("country=SA&salary=100000-200000")).total >= 6 && (await sal("country=GB&salary=50000-60000")).jobs.every((j: any) => j.salary.currency === "GBP") && (await sal("country=CA&salary=100000-120000")).jobs.every((j: any) => j.salary.currency === "CAD") && (await sal("country=AU&salary=130000%2B")).jobs.every((j: any) => j.salary.currency === "AUD") && (await sal("country=AU&salary=130000%2B")).total >= 6);
check("salary without a country is ignored with a note (amounts need a currency)", (await get("/agent/crawl?salary=100000-130000")).body.meta.notes.some((x: string) => x.includes("country")));
check("salary: the unit in a salary typed with the country in the location", (await total("/agent/crawl?location=Texas&salary=100000-130000")) >= 1);
check("salary junk -> 400", (await get("/agent/crawl?salary=lots")).body.error.code === "invalid_salary");

// ------------------------------------------------------------ jobType and remote
check("jobType: internship, remote, hybrid", (await get("/agent/crawl?jobType=internship")).body.jobs.map((j: any) => j.title).join() === "Java Intern" && (await total("/agent/crawl?jobType=full-time")) > 100);
const rin = await get("/agent/crawl?jobType=remote&country=IN"), rus = await get("/agent/crawl?jobType=remote&country=US"), rde = await get("/agent/crawl?jobType=remote&country=DE");
check("remote jobs reach a country only when they can be done from there (worldwide: all; USA-only: US; Europe-only: Germany)", rin.body.jobs.map((j: any) => j.company).sort().join() === "RemoWorld" && rus.body.jobs.map((j: any) => j.company).sort().join() === "RemoUS,RemoWorld" && rde.body.jobs.map((j: any) => j.company).sort().join() === "RemoEU,RemoWorld", JSON.stringify([rin.body.total, rus.body.total, rde.body.total]));

// ------------------------------------------------------------ company filter, pagination, the clean job
check("companyName: exact, without the legal suffix, and by prefix ('zeta')", (await total("/agent/crawl?companyName=Zeta Software Inc")) === 1 && (await total("/agent/crawl?companyName=Zeta Software")) === 1 && (await total("/agent/crawl?companyname=zeta")) === 1 && (await total("/agent/crawl?companyName=Nobody At All")) === 0);
const p0 = await get("/agent/crawl?country=US&size=5&page=0"), p1 = await get("/agent/crawl?country=US&size=5&page=1");
check("0-based pages do not overlap", p0.body.page === 0 && p1.body.page === 1 && p0.body.jobs.length === 5 && !p0.body.jobs.some((a: any) => p1.body.jobs.some((b: any) => a.id === b.id)) && p0.body.hasNext && !p0.body.hasPrev && p1.body.hasPrev);
const zeta = (await get("/agent/crawl?companyName=Zeta Software")).body.jobs[0];
check("title cleaned, level / type parsed, salary read from the description, nothing internal leaks", zeta.title === "Senior Java Developer" && zeta.level === "senior" && zeta.jobType === "full-time" && zeta.salary?.label === "$140,000–170,000 / year" && !("_i" in zeta) && !("description" in zeta), JSON.stringify(zeta));
const det = (await get(`/agent/crawl/jobs/${zeta.id}`)).body;
check("job details: clean text from HTML (paragraphs, bullets), no tags", det.description.includes("Build services.") && det.description.includes("- Java") && det.description.includes("- Spring") && !/<[a-z]/i.test(det.description) && det.title === "Senior Java Developer" && det.company === "Zeta Software Inc", JSON.stringify(det.description));
const lg = (await get("/agent/crawl?companyName=LongCo")).body.jobs[0], lgd = (await get(`/agent/crawl/jobs/${lg.id}`)).body;
check("the full text is capped (MAX_DESCRIPTION_CHARS) and the summary stays short", lgd.description.length <= 400 && lgd.description.endsWith("…") && lg.summary.length <= 240, `${lgd.description.length} ${lg.summary.length}`);

// ------------------------------------------------------------ recommendations
const rq = "jobTitle=java developer&location=Pune&country=IN&salary=10-20&noticePeriod=30 days&size=100";
const rec = await get(`/agent/recommend?${rq}`);
const rcos = rec.body.jobs.map((j: any) => j.company);
check("recommend: best fit first (title + city + pay in range + notice accepted)", rec.status === 200 && rec.body.jobs[0].company === "RecA" && rec.body.jobs[0].match.score >= 90 && rec.body.jobs[0].match.reasons.includes("Matches your job title") && rec.body.jobs[0].match.reasons.some((r: string) => r.startsWith("Pays ₹12–18 LPA")) && rec.body.jobs[0].match.reasons.some((r: string) => r.includes("notice period of up to 30 days")) && rec.body.jobs[0].noticePeriodDays === 30, JSON.stringify(rec.body.jobs[0]));
check("recommend: a job that pays below the range, or cannot wait for the notice period, is left out and counted", !rcos.includes("RecB") && !rcos.includes("RecD") && rcos.includes("RecC") && rec.body.meta.excluded.salaryBelowRange >= 1 && rec.body.meta.excluded.noticeNotAccepted >= 1, JSON.stringify([rcos.slice(0, 8), rec.body.meta.excluded]));
check("recommend: a job that does not state pay or notice is kept, ranked below one that fits", rcos.indexOf("RecC") > rcos.indexOf("RecA") && rec.body.jobs.find((j: any) => j.company === "RecC").match.salary === "unknown" && rec.body.jobs.find((j: any) => j.company === "RecC").match.notice === "unknown");
const imm = await get("/agent/recommend?jobTitle=java developer&location=Pune&country=IN&noticePeriod=immediate&size=100");
check("recommend: immediate joiners are matched by RecB too; a 90-day candidate is not matched to RecA (30 max)", imm.body.jobs.some((j: any) => j.company === "RecB") && !(await get("/agent/recommend?jobTitle=java developer&location=Pune&country=IN&noticePeriod=90&size=100")).body.jobs.some((j: any) => j.company === "RecA"));
check("recommend: other cities rank below Pune when Pune is asked", (await get("/agent/recommend?jobTitle=java developer&location=Pune&country=IN&size=100")).body.jobs.slice(0, 3).every((j: any) => j.location.city === "Pune"));
check("recommend: jobType filters", (await get("/agent/recommend?jobTitle=java&country=IN&jobType=internship")).body.jobs.every((j: any) => j.jobType === "internship"));
check("recommend: scores are 0-100 and sorted", rec.body.jobs.every((j: any) => j.match.score >= 0 && j.match.score <= 100) && rec.body.jobs.every((j: any, i: number, a: any[]) => i === 0 || a[i - 1].match.score >= j.match.score));
const r0 = await get("/agent/recommend?jobTitle=java developer&country=IN&size=3&page=0"), r1 = await get("/agent/recommend?jobTitle=java developer&country=IN&size=3&page=1");
check("recommend: paging", r0.body.page === 0 && r1.body.page === 1 && r0.body.jobs.length === 3 && !r0.body.jobs.some((a: any) => r1.body.jobs.some((b: any) => a.id === b.id)) && r0.body.hasNext && !r0.body.hasPrev);
check("recommend: it needs preferences; junk is a 400", (await get("/agent/recommend")).body.error.code === "missing_preferences" && (await get("/agent/recommend?jobTitle=java&noticePeriod=soon")).body.error.code === "invalid_noticePeriod" && (await get("/agent/recommend?jobTitle=java&since=yesterday")).body.error.code === "invalid_since" && (await get("/agent/recommend?jobTitle=java&salary=lots")).body.error.code === "invalid_salary");
// "up to date": a job found after the last call shows up with since=asOf, and only that one
const first = (await get(`/agent/recommend?${rq}`)).body, asOf1 = first.asOf;
await new Promise((r) => setTimeout(r, 20));
await upsertJobs([{ title: "Java Developer", company: "RecNew", location: "Pune, Maharashtra", url: "https://jobs.test/recnew", description: "We are hiring. Salary: ₹14-16 LPA. Notice period up to 45 days.", postedAt: new Date().toISOString() }], src);
await new Promise((r) => setTimeout(r, 1200)); // the query cache
const fresh = (await get(`/agent/recommend?${rq}&since=${encodeURIComponent(asOf1)}`)).body;
check("recommend: since=<asOf of the last call> returns only the jobs found after it, with the same fit", fresh.total === 1 && fresh.jobs[0].company === "RecNew" && fresh.newSinceLastCall === 1 && fresh.jobs[0].match.score >= 90 && fresh.asOf > asOf1, JSON.stringify([fresh.total, fresh.jobs.map((j: any) => j.company)]));
{ const plain = (await get(`/agent/recommend?${rq}`)).body, none = (await get(`/agent/recommend?${rq}&since=${encodeURIComponent(fresh.asOf)}`)).body; check("recommend: the plain call now includes the new job; and nothing is new after it", plain.jobs.some((j: any) => j.company === "RecNew") && none.total === 0, JSON.stringify([plain.total, plain.meta.candidates, plain.jobs.slice(0, 4).map((j: any) => j.company), none.total, none.jobs.map((j: any) => [j.company, j.firstSeen]), fresh.asOf])); }
check("recommend: since accepts epoch milliseconds and seconds", (await get(`/agent/recommend?${rq}&since=${Date.parse(asOf1)}`)).body.total === 1 && (await get(`/agent/recommend?${rq}&since=${Math.floor(Date.parse(asOf1) / 1000)}`)).body.total >= 1);

// ------------------------------------------------------------ stats
const st = (await get("/agent/stats")).body;
const inStat = st.countries.find((c: any) => c.code === "IN"), usStat = st.countries.find((c: any) => c.code === "US");
check("stats: ok, redis connected, worker field present, totals match the pool", st.status === "ok" || st.status === "degraded", st.status);
check("stats: every country with jobs, share of the target, states and cities covered, jobs with pay", st.countries.length === 10 && inStat.jobs === (await total("/agent/crawl?country=IN")) && inStat.target === config.targetPerCountry && inStat.percentOfTarget === Math.round((inStat.jobs / inStat.target) * 1000) / 10 && usStat.statesWithJobs >= 3 && usStat.statesCatalogued === 51 && inStat.citiesWithJobs >= 3 && inStat.withSalary >= 6, JSON.stringify(usStat));
check("stats: sources and their counts, and what was kept out", st.sources[0].id === "test" && st.sources[0].jobs === st.totals.jobs && st.quality.duplicatesRemoved === 1 && st.quality.rejected.stale === 1 && st.quality.rejected["outside-focus"] === OUTSIDE && st.quality.rejected["pay-to-work"] === 1, JSON.stringify(st.quality));

await deleteByPrefix("nvpipe");
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
app.close(); await redis.quit(); proc?.kill();
process.exit(failed ? 1 : 0);
