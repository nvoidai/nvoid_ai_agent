/** /agent/match: profile -> ranked jobs with reasons and an LLM-ready context block. Run: npm test */
import { spawn, type ChildProcess } from "node:child_process";
let proc: ChildProcess | undefined;
const url = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6395/0";
if (!process.env.TEST_REDIS_URL) { proc = spawn("redis-server", ["--port", "6395", "--save", "", "--appendonly", "no"], { stdio: "ignore" }); await new Promise((r) => setTimeout(r, 600)); }
Object.assign(process.env, { FOCUS_COUNTRIES: "", REDIS_URL: url, REDIS_PREFIX: "nvmatch", API_KEY: "key", QUERY_CACHE_SECONDS: "1", NODE_ENV: "test" });
const { redis, deleteByPrefix } = await import("../src/redis.js");
const { upsertJobs } = await import("../src/store.js");
const { createApp } = await import("../src/app.js");
let failed = 0;
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : "  -> " + d}`); if (!ok) failed++; };
await deleteByPrefix("nvmatch");
const now = new Date().toISOString(), old = new Date(Date.now() - 25 * 86400000).toISOString();
const J = (title: string, location: string, description: string, postedAt = now, n = Math.random()) => ({ title, location, description, url: `https://j.example/${n}`, company: "Co" + Math.floor(n * 100), postedAt });
await upsertJobs([
  J("Java Backend Developer", "Noida, India", "Java, Spring Boot, PostgreSQL, AWS and Docker."),                 // best: all skills, Noida
  J("Java Developer", "Gurugram, India", "Java and Spring Boot microservices."),                                // nearby, fewer skills
  J("Java Developer", "Berlin, Germany", "Java, Spring Boot, PostgreSQL, AWS."),                                // wrong place
  J("Python Developer", "Noida, India", "Python and Django only."),                                             // no overlap
  J("Backend Developer", "Noida, India", "Node.js, MongoDB and Redis.", old),                                   // title fits, no skill overlap
  J("Flutter Developer", "Pune, India", "Flutter, Dart, Firebase."),
], { id: "t", name: "t", type: "feed" });

const profile = "Backend developer with 5 years of Java, Spring Boot, PostgreSQL and AWS experience. Based in Noida. Used Docker daily.";
const { matchJobs } = await import("../src/match.js");
const r = await matchJobs({ text: profile, context: true });
check("profile text -> skills, title and city are extracted", r.profile.skills.includes("Java") && r.profile.skills.includes("Spring Boot") && r.profile.location === "Noida" && r.profile.titles.length >= 1, JSON.stringify(r.profile));
check("best job ranks first, with its reason", r.jobs[0].title === "Java Backend Developer" && r.jobs[0].matchedSkills.length >= 4 && /Noida/.test(r.jobs[0].why), JSON.stringify(r.jobs.map((j) => [j.title, j.location.raw, j.score])));
check("scores are sorted high -> low", r.jobs.every((j, i) => i === 0 || r.jobs[i - 1].score >= j.score));
check("nearby (Gurugram) ranks below Noida; Berlin is not offered for a Noida profile", r.jobs.findIndex((j) => /Gurugram/.test(j.location.raw)) > 0 && !r.jobs.some((j) => /Berlin/.test(j.location.raw)));
check("unrelated jobs (Flutter, Python-only) are not returned", !r.jobs.some((j) => /Flutter|^Python/.test(j.title)));
check("missing skills are shown (what the job asks beyond the profile)", r.jobs[0].missingSkills.every((s) => !r.profile.skills.map((x) => x.toLowerCase()).includes(s)));
check("context block is ready for an LLM prompt (title, company, apply link)", !!r.context && r.context.includes("Java Backend Developer") && r.context.includes("https://j.example/") && r.context.length < 8000);
check("explicit location overrides the one in the text", (await matchJobs({ text: profile, location: "berlin" })).jobs[0].location.raw.includes("Berlin"));
check("empty profile is rejected", await matchJobs({ text: "hello" }).then(() => false, () => true));

const app = createApp().listen(0); await new Promise((x) => setTimeout(x, 100));
const api = `http://127.0.0.1:${(app.address() as any).port}`;
const post = (b: unknown, key = "key") => fetch(api + "/agent/match", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify(b) });
const a = await post({ text: profile, limit: 3, context: true }), body = (await a.json()) as any;
check("POST /agent/match (auth, JSON body, limit)", a.status === 200 && body.jobs.length === 3 && typeof body.context === "string");
check("needs the API key", (await post({ text: profile }, "bad")).status === 401);
check("400 with a clear message for an empty profile", (await post({ text: "hello" })).status === 400);
const g = await fetch(api + "/agent/match?skills=flutter,dart&location=pune", { headers: { "x-api-key": "key" } });
check("GET /agent/match?skills=...&location=... works too", ((await g.json()) as any).jobs[0].title === "Flutter Developer");

await deleteByPrefix("nvmatch");
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
app.close(); await redis.quit(); proc?.kill(); process.exit(failed ? 1 : 0);
