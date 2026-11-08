/**
 * End-to-end test of the whole engine against a local mock internet:
 * crawl (ATS APIs + careers page + sitemap + robots.txt) -> index -> search by title+city -> close removed jobs
 * -> internal jobs -> auto-apply (real browser) -> morning mail -> recruiter ranking -> scale.
 * No API keys, no external network. Run: npm test
 */
import http from "node:http";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const dataDir = "/tmp/nvoid-engine-test";
await rm(dataDir, { recursive: true, force: true });
await mkdir(dataDir, { recursive: true });
Object.assign(process.env, { DB_PATH: ":memory:", DATA_DIR: dataDir, HOST_DELAY_MS: "0", HEADLESS: "true", APPLIER: "playwright", APPLY_DELAY_SECONDS: "0", MAX_APPLICATIONS_PER_RUN: "3", MIN_APPLY_SCORE: "70" });

const { config } = await import("../src/config.js");
const db = await import("../src/db.js");
const { crawlDue } = await import("../src/crawl/crawler.js");
const { searchJobs } = await import("../src/search.js");
const { syncFromFile } = await import("../src/sync.js");
const { autoApply } = await import("../src/agent.js");
const { ProfileSchema } = await import("../src/profile.js");
const { sendRecommendations } = await import("../src/recommend.js");
const { rankCandidates } = await import("../src/candidates.js");
const { applyability } = await import("../src/apply/policy.js");
const { matchCity } = await import("../src/geo.js");

// ---------------- mock internet ----------------
const submissions: string[] = [];
const internalApplies: any[] = [];
let acmeJobs: any[] = [];
const ld = (title: string, city: string, desc: string, url?: string) =>
  `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title, description: `<p>${desc}</p>`, hiringOrganization: { name: "Initech" }, jobLocation: { address: { "@type": "PostalAddress", addressLocality: city, addressCountry: "IN" } }, ...(url ? { url } : {}) })}</script>`;
const FORM = `<form method="POST" action="/submit" enctype="multipart/form-data">
 <label>Full name <input name="n" required></label><label>Email <input type="email" name="e" required></label>
 <label>Phone <input type="tel" name="p" required></label><label>Resume <input type="file" name="r" required></label>
 <label>Cover letter <textarea name="c"></textarea></label><label><input type="checkbox" required> I agree to the privacy policy</label>
 <button type="submit">Submit application</button></form>`;
let base = "";
const server = http.createServer((req, res) => {
  const u = req.url ?? "";
  const json = (o: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  res.setHeader("content-type", "text/html");
  if (u === "/gh/acme") return json({ jobs: acmeJobs.map((j) => ({ id: j.id, title: j.title, absolute_url: `${base}/form/gh${j.id}`, location: { name: j.loc }, content: `&lt;p&gt;${j.desc}&lt;/p&gt;` })) });
  if (u === "/lv/globex") return json([{ text: "Python Developer", hostedUrl: `${base}/form/lv1`, categories: { location: "Noida" }, descriptionPlain: "Django and Flask" }, { text: "Java Developer", hostedUrl: `${base}/form/lv2`, categories: { location: "Hyderabad, India" }, descriptionPlain: "Spring Boot services" }]);
  if (u === "/wk/workabletest") return json({ name: "WkCo", jobs: [{ title: "Data Analyst", shortcode: "AB1", city: "Delhi", country: "India", url: `${base}/form/wk1`, telecommuting: false }] });
  if (u === "/bh/bamboocorp") return json({ result: [{ id: "5", jobOpeningName: "Sales Executive", location: { city: "Mumbai", state: "MH" }, isRemote: false }] });
  if (/^\/(ab|sr|rc|wk|bh|bz)\//.test(u)) { res.statusCode = 404; return res.end("{}"); }
  if (u === "/robots.txt") { res.setHeader("content-type", "text/plain"); return res.end(`User-agent: *\nDisallow: /careers/private\nSitemap: ${base}/sitemap.xml`); }
  if (u === "/sitemap.xml") return res.end(`<urlset><url><loc>${base}/careers/job/3</loc></url><url><loc>${base}/careers/private/job/9</loc></url></urlset>`);
  if (u === "/careers") return res.end(`<h1>Careers</h1><a href="/careers/job/1">Java Developer</a><a href="/careers/job/2">Data Analyst</a><a href="/careers/private/job/9">Secret</a>`);
  if (u === "/careers/job/1") return res.end(`<html><head>${ld("Java Developer", "New Delhi", "Spring Boot, PostgreSQL, 2+ years.")}</head><body><a href="/form/initech1">Apply now</a></body></html>`);
  if (u === "/careers/job/2") return res.end(`<html><head>${ld("Data Analyst", "Mumbai", "SQL and Excel")}</head></html>`);
  if (u === "/careers/job/3") return res.end(`<html><head>${ld("Java Developer", "Delhi NCR", "Microservices with Java.")}</head><body><a href="/form/initech3">Apply</a></body></html>`);
  if (u === "/careers/private/job/9") return res.end(`<html><head>${ld("Java Developer", "Delhi", "SHOULD NEVER BE INDEXED")}</head></html>`);
  if (u.startsWith("/form/")) return res.end(`<html><body>${FORM}</body></html>`);
  if (u === "/submit") { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => { submissions.push(Buffer.concat(c).toString("latin1")); res.end("<h1>Thank you for applying!</h1>"); }); return; }
  if (u === "/internal-apply") { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => { internalApplies.push(JSON.parse(Buffer.concat(c).toString())); res.end("{}"); }); return; }
  res.statusCode = 404; res.end("nf");
});
await new Promise<void>((r) => server.listen(0, r));
base = `http://localhost:${(server.address() as any).port}`;
Object.assign(config.atsUrls, { greenhouse: `${base}/gh/{token}`, lever: `${base}/lv/{token}`, ashby: `${base}/ab/{token}`, smartrecruiters: `${base}/sr/{token}?offset={offset}`, recruitee: `${base}/rc/{token}`, workable: `${base}/wk/{token}`, bamboohr: `${base}/bh/{token}`, breezy: `${base}/bz/{token}` });
config.internalApplyUrl = `${base}/internal-apply`;

acmeJobs = [
  { id: 1, title: "Java Developer", loc: "Delhi", desc: "Java Spring Boot PostgreSQL AWS. 2+ years." },
  { id: 2, title: "Java Engineer", loc: "Gurgaon, Haryana", desc: "Java microservices." },
  { id: 3, title: "Java Developer", loc: "Bengaluru, Karnataka", desc: "Java backend." },
  { id: 4, title: "Senior Java Architect", loc: "Delhi", desc: "Architecture. 10+ years." },
  { id: 5, title: "Marketing Manager", loc: "Delhi", desc: "Brand and campaigns." },
  { id: 6, title: "Java Developer", loc: "Remote - Worldwide", desc: "Java anywhere." },
  { id: 7, title: "Backend Developer (Java, Spring Boot)", loc: "South Delhi", desc: "APIs with Spring Boot." },
  { id: 8, title: "Software Engineer", loc: "Noida", desc: "You will write Java and Kotlin services." },
  { id: 9, title: "Java Developer", loc: "Mumbai", desc: "Java." },
];

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };
const titles = (r: ReturnType<typeof searchJobs>) => r.jobs.map((j) => `${j.title}|${j.location}`);

// ---------------- 1. companies.txt -> database ----------------
const companiesFile = path.join(dataDir, "companies.txt");
await writeFile(companiesFile, `# test pool\nAcme Technologies Pvt Ltd\nGlobex | Delhi\nInitech | ${base}/careers | Delhi   # any careers page\nWorkabletest\nBamboocorp\nNope Co\n`);
const sync = await syncFromFile({ file: companiesFile });
check("companies.txt: names probed on job boards (Greenhouse/Lever/Workable/BambooHR) + a careers-page line", sync.seed.added.length === 5, JSON.stringify(sync.seed));
check("company not on any supported board is kept and reported (needs careers URL)", sync.needCareersUrl.join() === "Nope Co", JSON.stringify(sync.needCareersUrl));
check("sync crawled everything with no errors", sync.errors.length === 0 && sync.crawled === 6, JSON.stringify(sync));
check("jobs stored in the database: ATS + careers page + sitemap + workable + bamboohr (9+2+3+1+1 = 16)", sync.poolSize === 16 && db.stats().openJobs === 16, JSON.stringify(db.stats()));
check("robots.txt respected: disallowed job never stored", !db.rows("SELECT 1 FROM jobs WHERE description LIKE '%NEVER BE INDEXED%'").length);
const sync2 = await syncFromFile({ file: companiesFile });
check("second sync: nothing re-probed or re-crawled, no duplicates", sync2.seed.added.length === 0 && sync2.seed.existing === 5 && sync2.newJobs === 0 && sync2.poolSize === 16, JSON.stringify(sync2));

// ---------------- 2. search by title + city ----------------
let r = searchJobs({ title: "Java Developer", city: "Delhi" });
const t = titles(r);
console.log("   Java Developer / Delhi ->", r.jobs.map((j) => `${j.title} [${j.location}] ${j.geo} ${j.score}`).join("\n      "));
const has = (title: RegExp, loc: RegExp) => r.jobs.some((j) => title.test(j.title) && loc.test(j.location) && j.geo === "exact");
check("Delhi: finds Delhi, New Delhi, South Delhi, Delhi NCR jobs (all exact)", has(/^Java Developer$/, /^Delhi$/) && has(/^Java Developer$/, /^New Delhi/) && has(/^Backend Developer/, /South Delhi/) && has(/^Java Developer$/, /^Delhi NCR/), t.join(" ; "));
check("Delhi: Gurgaon 'Java Engineer' + Noida desc-match found as NEARBY", r.jobs.some((j) => j.location.includes("Gurgaon") && j.geo === "nearby") && r.jobs.some((j) => j.location === "Noida" && j.geo === "nearby"), t.join(" ; "));
check("Delhi: remote Java job included, ranked as remote", r.jobs.some((j) => j.geo === "remote"));
check("Delhi: Bengaluru/Mumbai/Hyderabad, Marketing, Python excluded", !t.some((x) => /Bengaluru|Mumbai|Hyderabad|Marketing|Python/.test(x)), t.join(" ; "));
const geoOrder = r.jobs.map((j) => j.geo);
check("ranking: exact city before nearby before remote", geoOrder.indexOf("nearby") > geoOrder.lastIndexOf("exact") - 1 && geoOrder.indexOf("remote") > geoOrder.indexOf("nearby"), geoOrder.join());

r = searchJobs({ title: "Java Developer", city: "Bangalore" });
check("alias: 'Bangalore' finds Bengaluru jobs, not Delhi", r.jobs.some((j) => j.location.includes("Bengaluru") && j.geo === "exact") && !r.jobs.some((j) => /Delhi/.test(j.location)), titles(r).join(" ; "));
r = searchJobs({ title: "Java Developer", city: "Delhi NCR" });
check("'Delhi NCR' treats Gurgaon and Noida as exact", r.jobs.some((j) => j.location.includes("Gurgaon") && j.geo === "exact") && r.jobs.some((j) => j.location === "Noida" && j.geo === "exact"));
r = searchJobs({ title: "Java Programmer", city: "Mumbai" });
check("title synonyms: 'Java Programmer' finds 'Java Developer'", r.jobs.some((j) => j.title === "Java Developer" && j.location === "Mumbai"), titles(r).join(" ; "));
r = searchJobs({ title: "Java Developer", city: "Delhi", includeRemote: false });
check("includeRemote=false drops remote jobs", !r.jobs.some((j) => j.geo === "remote"));
r = searchJobs({ title: "Java Developer", city: "Delhi", limit: 3, page: 2 });
check("pagination", r.jobs.length === 3 && r.total > 6, `${r.jobs.length}/${r.total}`);
check("geo unit: Gurugram==Gurgaon, 'Pan India' is country-level", matchCity("Gurugram", false, "Gurgaon").level === "exact" && matchCity("Pan India", false, "Delhi").level === "country");

// ---------------- 3. closing removed jobs ----------------
acmeJobs = acmeJobs.filter((j) => j.id !== 1);
await crawlDue({ force: true });
r = searchJobs({ title: "Java Developer", city: "Delhi" });
check("job removed from company board is closed in index", !titles(r).includes("Java Developer|Delhi"), titles(r).join(" ; "));
const again = await crawlDue({ force: true });
check("re-crawl does not duplicate jobs", db.stats().openJobs === 15 && again.every((c) => c.added === 0), JSON.stringify(db.stats()));

// ---------------- 4. internal nvoidai.com jobs ----------------
db.upsertJob({ title: "Java Developer", company: "Nvoid Partner Co", location: "Delhi", url: "https://nvoidai.com/jobs/77", description: "Spring Boot." }, { source: "nvoidai", provider: "nvoidai", company: "Nvoid Partner Co" });
r = searchJobs({ title: "Java Developer", city: "Delhi" });
check("internal nvoidai.com job ranks first", r.jobs[0].source === "nvoidai", `${r.jobs[0].source} ${r.jobs[0].score}`);
check("source filter works", searchJobs({ title: "Java Developer", city: "Delhi", source: "nvoidai" }).jobs.every((j) => j.source === "nvoidai"));
check("policy: login portals are never applyable", applyability({ source: "public", url: "https://www.naukri.com/job/1" }) === "none" && applyability({ source: "public", url: "https://acme.com/j" }) === "public" && applyability({ source: "nvoidai", url: "https://nvoidai.com/jobs/1" }) === "internal");

// ---------------- 5. auto apply (real browser) ----------------
await writeFile(path.join(dataDir, "resume.pdf"), "%PDF-1.4 test");
const profile = ProfileSchema.parse({ id: "u1", name: "Test User", email: "test.user@example.com", phone: "9999900000", titles: ["Java Developer"], cities: ["Delhi"], experienceYears: 3, skills: ["Java", "Spring Boot", "PostgreSQL", "AWS"], summary: "Backend developer.", resumePath: path.join(dataDir, "resume.pdf") });
const run1 = await autoApply(profile);
console.log("   run1:", run1.applications.map((a) => `${a.title} [${a.status}] ${a.score}`).join(" ; "));
check("auto mode applied to 3 best jobs (cap), internal job via backend webhook, public via browser", run1.applications.length === 3 && run1.applied === 3, JSON.stringify(run1.applications));
check("internal webhook received the application with the profile", internalApplies.length === 1 && internalApplies[0].profile.email === "test.user@example.com");
check("public company site actually received form submissions with correct data", submissions.length === 2 && submissions.every((s) => ["Test User", "test.user@example.com", "9999900000", "resume.pdf"].every((x) => s.includes(x))), String(submissions.length));
check("senior/architect job was NOT applied to", !run1.applications.some((a) => /Architect/.test(a.title)));
const run2 = await autoApply(profile);
check("second run never re-applies to the same job", run2.applications.every((a) => !run1.applications.some((b) => b.jobId === a.jobId)), JSON.stringify(run2.applications.map((a) => a.title)));
check("applications are logged with status", db.listApplications("u1").length === run1.applications.length + run2.applications.length);

// ---------------- 6. morning mail ----------------
const mail = await sendRecommendations(ProfileSchema.parse({ ...profile, id: "u2" }));
const html = mail.file ? await readFile(mail.file, "utf8") : "";
check("morning mail written with internal + public sections and the bot policy line", mail.sent > 0 && /nvoidai\.com/.test(html) && /Company career pages/.test(html) && /NvoidBot can apply/.test(html), JSON.stringify(mail));
const mail2 = await sendRecommendations(ProfileSchema.parse({ ...profile, id: "u2" }));
check("next morning does not repeat yesterday's picks", mail2.sent < mail.sent, `${mail.sent} -> ${mail2.sent}`);

// ---------------- 7. recruiter ranking ----------------
const ranked = rankCandidates({ title: "Java Developer", description: "Java Spring Boot PostgreSQL AWS Docker. 3+ years.", location: "Delhi", remote: false }, [
  { id: "a", name: "Weak", skills: ["Photoshop"], experienceYears: 1, city: "Mumbai", currentTitle: "Graphic Designer", experience: [] },
  { id: "b", name: "Strong", skills: ["Java", "Spring Boot", "PostgreSQL", "AWS", "Docker"], experienceYears: 4, city: "Noida", currentTitle: "Java Developer", experience: [{ title: "Backend Engineer" }] },
  { id: "c", name: "Mid", skills: ["Java"], experienceYears: 3, city: "Delhi", currentTitle: "Support Engineer", experience: [] },
]);
check("recruiter ranking: best candidate first with reasons", ranked[0].name === "Strong" && ranked[2].name === "Weak" && ranked[0].reasons.length >= 3, JSON.stringify(ranked));

// ---------------- 8. scale ----------------
db.db().exec("BEGIN");
const cities = ["Delhi", "Gurgaon", "Noida", "Bengaluru", "Mumbai", "Hyderabad", "Pune", "Chennai", "Kolkata", "Remote"];
const roles = ["Java Developer", "Python Developer", "Data Analyst", "Product Manager", "QA Engineer", "DevOps Engineer", "Sales Executive", "UI/UX Designer", "React Developer", "Accountant"];
for (let i = 0; i < 10_000; i++) db.upsertJob({ title: roles[i % 10], company: `Co${i % 400}`, location: cities[(i * 7) % 10], url: `https://scale.test/job/${i}`, description: "We are hiring. Strong communication and teamwork needed." }, { source: "public", provider: "test" });
db.db().exec("COMMIT");
const t0 = performance.now();
r = searchJobs({ title: "Java Developer", city: "Delhi", limit: 20 });
const ms = Math.round(performance.now() - t0);
check(`search over ${db.stats().openJobs} jobs returns in ${ms} ms`, ms < 1500 && r.total > 50, `${ms}ms total=${r.total}`);

server.close();
console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failed ? 1 : 0);
