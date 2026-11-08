import express from "express";
import { autoApply } from "./agent.js";
import { CandidateSchema, rankCandidates } from "./candidates.js";
import { config } from "./config.js";
import { crawlDue } from "./crawl/crawler.js";
import { allProfiles, browseJobs, canonicalUrl, closeJob, getJob, getProfile, jobIdFor, listApplications, listCompanies, saveProfile, stats, upsertCompany, upsertJob } from "./db.js";
import { seedCompanies } from "./discover.js";
import { syncFromFile } from "./sync.js";
import http from "node:http";
import { liveRoutes } from "./live/http.js";
import { attachLive } from "./live/ws.js";
import { ProfileSchema } from "./profile.js";
import { sendRecommendations } from "./recommend.js";
import { searchJobs } from "./search.js";

const app = express();
app.use(express.json({ limit: "5mb" }));
app.get("/health", (_req, res) => res.json({ ok: true, ...stats() }));
app.use(liveRoutes); // live search authenticates itself (short-lived token) so browsers never hold the API key
app.use((req, res, next) => (req.header("x-api-key") === config.apiKey ? next() : res.status(401).json({ error: "unauthorized" })));

const wrap = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => res.status(500).json({ error: String(e.message ?? e) }));

// Browse the open index for the public job catalogue.
app.get("/jobs", (req, res) => {
  const remote = req.query.remote === "true" ? true : req.query.remote === "false" ? false : undefined;
  res.json(browseJobs({
    page: Number(req.query.page ?? 1),
    limit: Number(req.query.limit ?? 24),
    query: String(req.query.query ?? ""),
    location: String(req.query.location ?? ""),
    company: String(req.query.company ?? ""),
    provider: String(req.query.provider ?? ""),
    remote,
    sort: String(req.query.sort ?? "newest")
  }));
});

// Search the own index: GET /search?title=java developer&city=delhi&page=1&limit=20
app.get("/search", (req, res) => {
  const title = String(req.query.title ?? "").trim();
  if (!title) return res.status(400).json({ error: "title required" });
  res.json(searchJobs({
    title, city: req.query.city ? String(req.query.city) : undefined, page: Number(req.query.page ?? 1), limit: Number(req.query.limit ?? 20),
    includeRemote: req.query.remote !== "false", source: req.query.source as any,
    experienceYears: req.query.experience !== undefined ? Number(req.query.experience) : undefined, minScore: Number(req.query.minScore ?? 0),
  }));
});
app.get("/stats", (_req, res) => res.json(stats()));

// Index management
app.get("/companies", (_req, res) => res.json(listCompanies()));
app.post("/companies", (req, res) => {
  const b = req.body ?? {};
  if (!b.name || !(b.careersUrl || (b.atsType && b.atsToken))) return res.status(400).json({ error: "name and (careersUrl or atsType+atsToken) required" });
  res.json(upsertCompany({ name: b.name, careersUrl: b.careersUrl, atsType: b.atsType, atsToken: b.atsToken, locations: b.locations }));
});
app.post("/companies/seed", wrap(async (req, res) => res.json(await seedCompanies(String((req.body?.names ?? []).join?.(",") ?? req.body?.names ?? ""), req.body?.locations ?? []))));
app.post("/crawl/run", wrap(async (req, res) => res.json(await crawlDue({ force: !!req.body?.force }))));

// nvoidai.com's own jobs. Push from your backend when a recruiter posts / closes a job.
app.post("/internal/jobs", (req, res) => {
  const out = (req.body?.jobs ?? []).map((j: any) => {
    const url = canonicalUrl(j.url ?? `https://nvoidai.com/jobs/${j.externalId ?? j.id}`);
    return upsertJob({ title: j.title, company: j.company, location: j.location, url, description: j.description, salary: j.salary, remote: !!j.remote, postedAt: j.postedAt }, { source: "nvoidai", provider: "nvoidai", company: j.company });
  });
  res.json({ upserted: out.length });
});
app.delete("/internal/jobs/:externalId", (req, res) => { closeJob(jobIdFor(`https://nvoidai.com/jobs/${req.params.externalId}`)); res.json({ closed: true }); });

// Profiles, auto mode, applications, morning mail
app.put("/profile", (req, res) => {
  const p = ProfileSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json(p.error.flatten());
  saveProfile(p.data.id, p.data); res.json(p.data);
});
app.get("/profile/:id", (req, res) => { const p = getProfile(req.params.id); p ? res.json(p) : res.status(404).json({ error: "not found" }); });
app.post("/agent/auto", wrap(async (req, res) => {
  const p = getProfile(String(req.body?.profileId ?? "me"));
  if (!p) return res.status(404).json({ error: "profile not found" });
  res.json(await autoApply(ProfileSchema.parse(p), req.body?.title ? { title: String(req.body.title), city: req.body.city } : undefined));
}));
app.get("/applications/:profileId", (req, res) => res.json(listApplications(req.params.profileId)));
app.post("/recommendations/send", wrap(async (req, res) => {
  const p = getProfile(String(req.body?.profileId ?? "me"));
  p ? res.json(await sendRecommendations(ProfileSchema.parse(p))) : res.status(404).json({ error: "profile not found" });
}));

// Recruiter side: rank applicants for a job by their full profile
app.post("/recruiter/rank", (req, res) => {
  const job = req.body?.jobId ? getJob(String(req.body.jobId)) : req.body?.job;
  if (!job) return res.status(404).json({ error: "job not found" });
  const c = CandidateSchema.array().safeParse(req.body?.candidates ?? []);
  if (!c.success) return res.status(400).json(c.error.flatten());
  res.json(rankCandidates({ title: job.title, description: job.description ?? "", location: job.location ?? "", remote: !!job.remote }, c.data));
});

const server = http.createServer(app);
attachLive(server);
server.listen(config.port, () => console.log(`nvoid-engine on :${config.port}  (REST + live search: ws://host:${config.port}/ws)`));

// ---- schedulers ----
const runCrawl = async () => {
  try {
    const r = await syncFromFile(); // companies.txt -> database (new names only) -> crawl what is due
    console.log(`sync: ${r.crawled} companies crawled, +${r.newJobs} new jobs, pool ${r.poolSize}`);
    for (const raw of allProfiles()) { const p = ProfileSchema.parse(raw); if (p.autoApply) console.log("auto-apply", p.id, JSON.stringify(await autoApply(p).then((r) => ({ applied: r.applied, queued: r.queued, failed: r.failed })))); }
  } catch (e) { console.error("crawl failed", e); }
};
setTimeout(runCrawl, 5_000);
setInterval(runCrawl, config.crawlIntervalHours * 3_600_000);

let lastMail = "";
setInterval(async () => {
  const now = new Date(), day = now.toISOString().slice(0, 10);
  if (now.getHours() !== config.recoHour || lastMail === day) return;
  lastMail = day;
  for (const raw of allProfiles()) { const p = ProfileSchema.parse(raw); if (p.emailRecommendations) await sendRecommendations(p).catch((e) => console.error("mail failed", p.id, e)); }
}, 60_000);
