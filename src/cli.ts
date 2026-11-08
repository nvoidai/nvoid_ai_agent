import { readFile } from "node:fs/promises";
import { autoApply } from "./agent.js";
import { crawlDue } from "./crawl/crawler.js";
import { listCompanies, stats, upsertCompany } from "./db.js";
import { seedCompanies } from "./discover.js";
import { ProfileSchema } from "./profile.js";
import { sendRecommendations } from "./recommend.js";
import { syncFromFile } from "./sync.js";
import { searchJobs } from "./search.js";

const [cmd, ...a] = process.argv.slice(2);
const profileFrom = async (f: string) => ProfileSchema.parse(JSON.parse(await readFile(f, "utf8")));

if (cmd === "sync") {
  // npm run sync [-- seeds/companies.txt]   companies.txt -> crawl -> database
  const r = await syncFromFile({ file: a.find((x) => !x.startsWith("--")), force: true, log: (x) => console.log(`${x.status === "ok" ? "OK " : "-- "} ${x.company}: ${x.found} jobs (+${x.added} new, ${x.closed} closed)${x.status === "ok" ? "" : "  " + x.status}`) });
  console.log(`\n${r.file}: ${r.seed.added.length} added, ${r.seed.existing} already known`);
  console.log(`pool now holds ${r.poolSize} open jobs (${r.newJobs} new this run)`);
  if (r.needCareersUrl.length) console.log(`\nadd a careers URL for these (format: Name | https://their-careers-page | Delhi):\n  ${r.needCareersUrl.join("\n  ")}`);
  if (r.errors.length) console.log(`\nerrors:\n  ${r.errors.join("\n  ")}`);
} else if (cmd === "seed") {
  // npm run seed -- seeds/companies.txt "Delhi,Remote"
  const r = await seedCompanies(a[0] ?? "seeds/companies.txt", (a[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  console.log(`added ${r.added.length}:\n  ${r.added.join("\n  ")}`);
  if (r.missing.length) console.log(`\nnot on a supported job board (add each with: npm run add-company -- "Name" "https://their-careers-page"):\n  ${r.missing.join(", ")}`);
} else if (cmd === "add-company") {
  upsertCompany({ name: a[0], careersUrl: a[1], locations: (a[2] ?? "").split(",").filter(Boolean) });
  console.log("added", a[0]);
} else if (cmd === "crawl") {
  const r = await crawlDue({ force: a.includes("--force"), log: (x) => console.log(`${x.status === "ok" ? "OK " : "ERR"} ${x.company}: ${x.found} jobs (+${x.added} new, ${x.closed} closed) ${x.status === "ok" ? "" : x.status}`) });
  console.log(`\ncrawled ${r.length} companies`, stats());
} else if (cmd === "search") {
  const res = searchJobs({ title: a[0] ?? "", city: a[1], limit: Number(a[2] ?? 20) });
  console.log(`${res.total} jobs found (searched a pool of ${res.pool} stored jobs)`);
  console.table(res.jobs.map((j) => ({ score: j.score, title: j.title, company: j.company, location: j.location.slice(0, 40), geo: j.geo, src: j.source })));
} else if (cmd === "apply") {
  // npm run apply -- data/profile.json "java developer" "delhi"
  const p = await profileFrom(a[0] ?? "data/profile.json");
  console.log(JSON.stringify(await autoApply(p, a[1] ? { title: a[1], city: a[2] } : undefined), null, 2));
} else if (cmd === "recommend") {
  console.log(await sendRecommendations(await profileFrom(a[0] ?? "data/profile.json")));
} else if (cmd === "stats") {
  console.log(stats()); console.table(listCompanies().map((c) => ({ company: c.name, board: c.ats_type ?? "career-page", jobs: c.job_count, status: c.last_status })));
} else {
  console.log(`usage:
  npm run sync                                        seeds/companies.txt -> crawl -> database (do this first)
  npm run seed -- seeds/companies.txt "Delhi"         only load companies, no crawl
  npm run add-company -- "Acme" "https://acme.com/careers"
  npm run crawl [-- --force]                          build/refresh the job index
  npm run search -- "java developer" "delhi"          search the index
  npm run apply -- data/profile.json [title] [city]   auto-apply (public + internal jobs)
  npm run recommend -- data/profile.json              send/write the morning mail
  npm run stats`);
}
