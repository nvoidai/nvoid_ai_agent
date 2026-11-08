/**
 * Live search test: real WebSocket + SSE clients against mock "job sites".
 * Checks streaming order, dedupe, city/title scoring, isolation of broken/slow sources, cancel, caching, auth,
 * and that NOTHING is saved to the database. Run: npm run test:live
 */
import http from "node:http";
import { WebSocket } from "ws";

process.env.DB_PATH = ":memory:";
process.env.HOST_DELAY_MS = "0";
const { config } = await import("../src/config.js");
const db = await import("../src/db.js");
const express = (await import("express")).default;
const { liveRoutes } = await import("../src/live/http.js");
const { attachLive } = await import("../src/live/ws.js");
const { signToken } = await import("../src/live/auth.js");
const { clearLiveCache } = await import("../src/live/sources.js");

const now = new Date().toISOString();
const hits: Record<string, number> = {};
let base = "";
const ld = (title: string, city: string) => `<html><head><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title, description: "<p>Java Spring Boot</p>", hiringOrganization: { name: "WebCo" }, jobLocation: { address: { addressLocality: city, addressCountry: "IN" } } })}</script></head></html>`;
const mock = http.createServer((req, res) => {
  const u = (req.url ?? "").split("?")[0];
  hits[u] = (hits[u] ?? 0) + 1;
  const json = (o: unknown) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  const page = new URL(req.url ?? "", "http://x").searchParams.get("page");
  if (u === "/remotive") return json({ jobs: [
    { title: "Java Developer", company_name: "RemoCo", candidate_required_location: "Worldwide", url: `${base}/j/r1`, description: "<p>Java Spring</p>", publication_date: now },
    { title: "Marketing Manager", company_name: "RemoCo", candidate_required_location: "Worldwide", url: `${base}/j/r2`, description: "brand", publication_date: now },
    { title: "Java Developer", company_name: "USCo", candidate_required_location: "USA Only", url: `${base}/j/r3`, description: "Java", publication_date: now }] });
  if (u === "/arbeitnow") return json({ data: page === "1" ? [
    { title: "Java Developer", company_name: "DeCo", location: "Berlin", remote: true, url: `${base}/j/a1`, description: "Java" },
    { title: "Java Developer", company_name: "RemoDe", location: "Remote", remote: true, url: `${base}/j/a2`, description: "Java" }] : [] });
  if (u === "/remoteok") return json([{ legal: "terms" }, { position: "Java Developer", company: "RemoCo", location: "Worldwide", url: `${base}/j/ok1`, tags: ["java"], date: now }]);
  if (u === "/wwr.rss") { res.setHeader("content-type", "application/rss+xml"); return res.end(`<rss><channel><item><title>WwrCo: Java Developer</title><region>Anywhere in the World</region><link>${base}/j/w1</link><description>Java</description><pubDate>${now}</pubDate></item></channel></rss>`); }
  if (u === "/himalayas/search") { res.statusCode = 500; return res.end("boom"); }
  if (u === "/himalayas/list") { res.statusCode = 404; return res.end("nf"); }
  if (u === "/workingnomads") return setTimeout(() => json([]), 3000);
  if (u === "/jobicy") return json({ jobs: [{ jobTitle: "Java Developer", companyName: "IndiaCo", jobGeo: "India", url: `${base}/j/jb1`, jobDescription: "Java", pubDate: now }] });
  if (u === "/muse") return json({ results: page === "1" ? [
    { name: "Java Developer", company: { name: "MuseCo" }, locations: [{ name: "New Delhi, India" }], refs: { landing_page: `${base}/j/m1` }, contents: "<p>Java</p>", publication_date: now },
    { name: "Chef", company: { name: "MuseCo" }, locations: [{ name: "New Delhi, India" }], refs: { landing_page: `${base}/j/m2` }, contents: "food", publication_date: now }] : [] });
  if (u === "/ddg") return res.end(`<html><body>
    <div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(base + "/job/web1")}">Java Developer - WebCo</a><a class="result__snippet">Apply now</a></div>
    <div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://www.naukri.com/job-listings-1")}">Java Developer - Naukri</a></div>
    <div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(base + "/listing")}">Java Developer Jobs in Delhi - Foo</a></div></body></html>`);
  if (u === "/job/web1") { res.setHeader("content-type", "text/html"); return res.end(ld("Java Developer", "New Delhi")); }
  res.statusCode = 404; res.end("nf");
});
await new Promise<void>((r) => mock.listen(0, r));
base = `http://localhost:${(mock.address() as any).port}`;
Object.assign(config.liveUrls, { remotive: `${base}/remotive?q={q}`, arbeitnow: `${base}/arbeitnow?page={page}`, remoteok: `${base}/remoteok`, wwr: `${base}/wwr.rss`, workingnomads: `${base}/workingnomads`, himalayasSearch: `${base}/himalayas/search?q={q}`, himalayas: `${base}/himalayas/list?o={offset}`, jobicy: `${base}/jobicy?tag={q}`, themuse: `${base}/muse?page={page}`, ddg: `${base}/ddg` });
config.liveSources = ["remotive", "arbeitnow", "remoteok", "weworkremotely", "workingnomads", "himalayas", "jobicy", "themuse", "web"];
config.liveTimeoutMs = 800;
config.liveWebGapMs = 0;

// ---- the engine's live endpoints
const app = express();
app.use(liveRoutes);
const server = http.createServer(app);
attachLive(server);
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as any).port;
const wsUrl = (q: string) => `ws://localhost:${port}/ws?${q}`;
const token = signToken();

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };

type Ev = any & { at: number };
function runSearch(msg: object, opts: { cancelAfterMs?: number; waitMs?: number } = {}): Promise<Ev[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl("token=" + token)), evs: Ev[] = [], t0 = Date.now();
    ws.on("open", () => { ws.send(JSON.stringify({ type: "search", id: "s1", ...msg })); if (opts.cancelAfterMs) setTimeout(() => ws.send(JSON.stringify({ type: "cancel", id: "s1" })), opts.cancelAfterMs); });
    ws.on("message", (d) => { const e = JSON.parse(d.toString()); evs.push({ ...e, at: Date.now() - t0 }); if (!opts.waitMs && (e.type === "done" || e.type === "error" || e.type === "cancelled")) ws.close(); });
    if (opts.waitMs) setTimeout(() => ws.close(), opts.waitMs);
    ws.on("close", () => resolve(evs));
    ws.on("error", reject);
  });
}
const jobsOf = (evs: Ev[]) => evs.filter((e) => e.type === "jobs").flatMap((e) => e.jobs.map((j: any) => ({ ...j, batch: e.source })));

// ---------------- 1. live search over WebSocket ----------------
const evs = await runSearch({ title: "java developer", city: "Delhi" });
const started = evs.find((e) => e.type === "started");
const jobs = jobsOf(evs);
console.log("   events:", evs.map((e) => e.type === "jobs" ? `jobs(${e.source}:${e.jobs.length})@${e.at}ms` : e.type === "source" ? `${e.source}:${e.status}@${e.at}ms` : e.type).join("  "));
console.log("   jobs:", jobs.map((j) => `${j.title} @ ${j.company} [${j.location}] ${j.geo} ${j.score}`).join("\n         "));
check("started event lists the sources", started && started.sources.length === 9, JSON.stringify(started));
check("6 unique relevant jobs from the live feeds", jobs.length === 6, String(jobs.length));
check("same job from two sites (Remotive + Remote OK) shown once", jobs.filter((j) => j.company === "RemoCo").length === 1);
check("irrelevant jobs filtered (Marketing Manager, Chef)", !jobs.some((j) => /Marketing|Chef/.test(j.title)));
check("country-restricted remote jobs hidden for Delhi (USA only, Berlin)", !jobs.some((j) => /USCo|DeCo/.test(j.company)));
check("Delhi jobs found live are scored as exact city matches (The Muse, web search)", ["MuseCo", "WebCo"].every((c) => jobs.find((j) => j.company === c)?.geo === "exact"), JSON.stringify(jobs.map((j) => [j.company, j.geo])));
check("exact-city jobs outrank remote ones", Math.min(...jobs.filter((j) => j.geo === "exact").map((j) => j.score)) > Math.max(...jobs.filter((j) => j.geo !== "exact").map((j) => j.score)));
check("login-portal results from web search were dropped (naukri, listing pages)", !jobs.some((j) => /naukri|listing/.test(j.url)));
const status = Object.fromEntries(evs.filter((e) => e.type === "source").map((e) => [e.source, e.status]));
check("broken source reports error, slow source reports timeout, the rest are ok", status.himalayas === "error" && status.workingnomads === "timeout" && ["remotive", "arbeitnow", "remoteok", "weworkremotely", "jobicy", "themuse", "web"].every((s) => status[s] === "ok"), JSON.stringify(status));
const firstJobsAt = Math.min(...evs.filter((e) => e.type === "jobs").map((e) => e.at));
const timeoutAt = evs.find((e) => e.type === "source" && e.source === "workingnomads")!.at;
check("results streamed live: first jobs arrived before the slow source timed out", firstJobsAt < timeoutAt - 200, `${firstJobsAt} vs ${timeoutAt}`);
check("done event is last and carries the total", evs.at(-1)?.type === "done" && evs.at(-1)?.total === 6, JSON.stringify(evs.at(-1)));
check("every job carries what the UI needs", jobs.every((j) => j.id && j.title && j.url && typeof j.score === "number" && j.geo && j.source && j.applyable));
check("NOTHING was saved: the database is still empty", db.poolSize() === 0);

// ---------------- 2. cache: many users, one fetch ----------------
clearLiveCache(); hits["/remotive"] = 0;
await runSearch({ title: "java developer", city: "Delhi", sources: ["remotive"] });
await runSearch({ title: "java developer", city: "Mumbai", sources: ["remotive"] });
check("second search served from the 10-minute memory cache (1 request to the site)", hits["/remotive"] === 1, String(hits["/remotive"]));

// ---------------- 3. cancel ----------------
clearLiveCache();
const cancelled = await runSearch({ title: "java developer", city: "Delhi", sources: ["workingnomads", "remotive"] }, { cancelAfterMs: 150, waitMs: 1500 });
check("cancel: acknowledged, and no events after it (no done, no slow-source result)", cancelled.some((e) => e.type === "cancelled") && !cancelled.some((e) => e.type === "done") && !cancelled.some((e) => e.type === "source" && e.source === "workingnomads"), JSON.stringify(cancelled.map((e) => e.type + ":" + (e.source ?? ""))));

// ---------------- 4. optional company pool shown first ----------------
db.upsertJob({ title: "Java Developer", company: "PoolCo", location: "Delhi", url: "https://poolco.test/j/1", description: "Spring Boot" }, { source: "public", provider: "test" });
const withPool = await runSearch({ title: "java developer", city: "Delhi", pool: true, sources: ["remotive"] });
check("pool=true: stored company jobs arrive first, then live ones", jobsOf(withPool)[0]?.company === "PoolCo" && jobsOf(withPool).some((j) => j.company === "RemoCo"), JSON.stringify(jobsOf(withPool).map((j) => j.company)));
check("live results still not written to the database (pool unchanged = 1)", db.poolSize() === 1);

// ---------------- 5. auth + validation ----------------
const bad = await new Promise<number>((resolve) => { const ws = new WebSocket(wsUrl("token=nope")); ws.on("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0)); ws.on("error", () => {}); ws.on("open", () => resolve(200)); });
check("bad token is rejected with 401", bad === 401, String(bad));
const viaKey = await new Promise<boolean>((resolve) => { const ws = new WebSocket(wsUrl("key=" + config.apiKey)); ws.on("open", () => { ws.close(); resolve(true); }); ws.on("error", () => resolve(false)); });
check("server-side clients can connect with the API key", viaKey);
const noTitle = await runSearch({ city: "Delhi" });
check("missing title -> error event, socket stays healthy", noTitle[0]?.type === "error" && /title/.test(noTitle[0].error), JSON.stringify(noTitle));
const expired = signToken(-10);
const expiredRes = await new Promise<number>((resolve) => { const ws = new WebSocket(wsUrl("token=" + expired)); ws.on("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0)); ws.on("error", () => {}); ws.on("open", () => resolve(200)); });
check("expired token is rejected", expiredRes === 401, String(expiredRes));

// ---------------- 6. SSE fallback (EventSource) ----------------
clearLiveCache();
const sse = await fetch(`http://localhost:${port}/live?title=java%20developer&city=Delhi&token=${token}&sources=remotive,themuse`);
const text = await sse.text();
const sseEvents = [...text.matchAll(/event: (\w+)\ndata: (.*)\n/g)].map((m) => ({ type: m[1], ...JSON.parse(m[2]) }));
check("SSE: content-type event-stream, jobs + done delivered", /event-stream/.test(sse.headers.get("content-type") ?? "") && sseEvents.some((e) => e.type === "jobs") && sseEvents.at(-1)?.type === "done", text.slice(0, 200));
const noAuth = await fetch(`http://localhost:${port}/live?title=java`);
check("SSE without token -> 401", noAuth.status === 401);

server.close(); mock.close();
console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL LIVE CHECKS PASSED");
process.exit(failed ? 1 : 0);
