import { config } from "./config.js";
import { indexStats } from "./store.js";
import { redis } from "./redis.js";
import { searchJobs } from "./search.js";
import { runDiscovery } from "./discover/index.js";
import { loadSeedFile } from "./registry.js";
import { forceDue, seedTasks, SCHED, syncBoardTasks } from "./worker/tasks.js";
import { startWorker } from "./worker/worker.js";

const [cmd, ...a] = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
if (cmd === "crawl") {
  // npm run crawl                -> companies + feeds, now       npm run crawl -- all   -> also every skill x place task
  const kinds = a[0] === "all" ? ["board", "feed", "skill", "discover"] : ["board", "feed"];
  await seedTasks(); console.log(`forced ${await forceDue(kinds)} tasks (${kinds.join(", ")}) to run now`);
  const w = startWorker(); let idle = 0;
  const timer = setInterval(async () => console.log(`... ${JSON.stringify(await indexStats().then((s) => ({ jobs: s.total, percentOfTarget: s.percentOfTarget, memory: s.redisMemory })))}`), 15_000);
  for (;;) { await sleep(4000); const due = await redis.zcount(SCHED(), "-inf", Date.now()); idle = due === 0 && w.inflight() === 0 ? idle + 1 : 0; if (idle >= 3) break; }
  clearInterval(timer); await w.stop(); console.log("done", await indexStats());
} else if (cmd === "discover") {
  console.log(`${await loadSeedFile()} companies from ${config.companiesFile}`);
  console.log(await runDiscovery({ log: console.log })); console.log(`${await syncBoardTasks()} company boards queued`);
} else if (cmd === "stats") console.log(JSON.stringify(await indexStats(), null, 2));
else if (cmd === "search") {
  const r = await searchJobs({ title: a[0], location: a[1], limit: 20 });
  console.log(`${r.total} jobs  tiers=${JSON.stringify(r.meta.tiers)}`); console.table(r.jobs.map((j) => ({ title: j.title.slice(0, 40), company: (j.company ?? "").slice(0, 22), where: j.location.raw.slice(0, 26), match: j.match?.location, skills: j.skills.slice(0, 3).join(","), source: j.source.id })));
} else console.log('usage:\n  npm run crawl [-- all]               crawl now (companies + feeds; "all" adds every skill x place task)\n  npm run discover                     grow the company list (Common Crawl, domains)\n  npm run stats                        what is in Redis\n  npm run search -- "java developer" noida');
await redis.quit();
