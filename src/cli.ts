import { config } from "./config.js";
import { buildStats } from "./stats.js";
import { k, redis } from "./redis.js";
import { searchJobs } from "./search.js";
import { runDiscovery } from "./discover/index.js";
import { listCompanies, loadSeedFile } from "./registry.js";
import { forceDue, seedTasks, SCHED, syncBoardTasks } from "./worker/tasks.js";
import { startWorker } from "./worker/worker.js";
import { assertPostgresReady, backfillRedisJobs, closePostgres, getPostgresUnresolved, isPostgresEnabled, isPostgresPrimary, purgeRedisJobData, verifyRedisPostgres } from "./postgres.js";

const [cmd, ...a] = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function status() {
  const runs = (await redis.lrange(k("runs"), 0, 199)).map((r) => JSON.parse(r) as { task: string; status: string; found: number; added: number });
  const group = (t: string) => { const [type, rest] = [t.slice(0, t.indexOf("|")), t.slice(t.indexOf("|") + 1)]; return type === "board" ? `board (${rest.split(":")[0]})` : type === "skill" ? `skill|${rest.split("|")[0]}` : t; };
  const g = new Map<string, { ok: number; err: number; found: number; added: number; sample?: string }>();
  for (const r of runs) { const x = g.get(group(r.task)) ?? { ok: 0, err: 0, found: 0, added: 0 }; if (r.status.startsWith("error")) { x.err++; x.sample ??= r.status.slice(0, 90); } else x.ok++; x.found += r.found; x.added += r.added; g.set(group(r.task), x); }
  console.log(`last ${runs.length} tasks, by source:`);
  console.table([...g].map(([source, x]) => ({ source, ok: x.ok, errors: x.err, jobsSeen: x.found, jobsNew: x.added, firstError: x.sample ?? "" })));
  const cos = await listCompanies(), by: Record<string, number> = {};
  for (const c of cos) by[c.atsType ?? (c.careersUrl ? "career-page" : "not probed yet")] = (by[c.atsType ?? (c.careersUrl ? "career-page" : "not probed yet")] ?? 0) + 1;
  console.log("company boards by type:", JSON.stringify(by), "| no public job board found:", cos.filter((c) => c.lastStatus?.startsWith("no public")).length);
  const s: any = await buildStats(); console.log(`jobs in storage: ${s.totals?.jobs}, memory ${s.connection?.redis?.memoryUsedMb} MB\nby country: ${JSON.stringify(Object.fromEntries((s.countries ?? []).map((c: any) => [c.code, c.jobs])))}\nby source: ${JSON.stringify(Object.fromEntries((s.sources ?? []).map((x: any) => [x.id, x.jobs])))}`);
}

if (cmd === "crawl") {
  // npm run crawl          -> company boards + feeds, then it stops by itself
  // npm run crawl -- all   -> also every skill x place search and company discovery (long)
  const all = a[0] === "all";
  const kinds = all ? ["board", "feed", "skill", "discover"] : ["board", "feed"], prefixes = kinds.map((x) => x + "|");
  await seedTasks(); console.log(`forced ${await forceDue(kinds)} tasks (${kinds.join(", ")}) to run now. Ctrl+C is safe: the queue lives in Redis and continues next time.`);
  const w = startWorker(() => {}, { kinds: prefixes });
  const left = async () => (await redis.zrangebyscore(SCHED(), "-inf", Date.now())).filter((id) => prefixes.some((p) => id.startsWith(p))).length;
  let idle = 0, tick = 0;
  for (;;) {
    await sleep(4000);
    const n = await left(); idle = n === 0 && w.inflight() === 0 ? idle + 1 : 0;
    if (++tick % 4 === 0) { const s: any = await buildStats(); console.log(`${new Date().toLocaleTimeString()}  jobs in storage: ${s.totals?.jobs}  | tasks waiting: ${n}, running: ${w.inflight()}  | memory ${s.connection?.redis?.memoryUsedMb} MB`); }
    if (idle >= 3) break;
  }
  await w.stop(); console.log("\nfinished.\n"); await status();
} else if (cmd === "discover") {
  console.log(`${await loadSeedFile()} companies from ${config.companiesFile}`);
  console.log(await runDiscovery({ log: console.log })); console.log(`${await syncBoardTasks()} company boards queued`);
} else if (cmd === "stats") console.log(JSON.stringify(await buildStats(), null, 2));
else if (cmd === "db:migrate") {
  if (!isPostgresEnabled()) {
    console.error("PostgreSQL is disabled. Set NVOID_JOBS_DATABASE_URL, then run npm run db:migrate.");
    process.exitCode = 1;
  } else {
    try {
      await assertPostgresReady();
      console.log("PostgreSQL schema is ready: career.monalisa.agent_jobs.");
    } catch (error) {
      console.error("PostgreSQL schema migration failed:", (error as Error).message);
      process.exitCode = 1;
    }
  }
}
else if (cmd === "db:backfill") {
  if (!isPostgresEnabled()) {
    console.error("PostgreSQL is disabled. Set NVOID_JOBS_DATABASE_URL, then run npm run db:backfill.");
    process.exitCode = 1;
  } else {
    try {
      const result = await backfillRedisJobs();
      console.log("PostgreSQL backfill complete:", JSON.stringify(result, null, 2));
    } catch (error) {
      console.error("PostgreSQL backfill failed:", (error as Error).message);
      process.exitCode = 1;
    }
  }
}
else if (cmd === "db:verify") {
  try {
    const result = await verifyRedisPostgres();
    console.log(JSON.stringify(result, null, 2));
    if (!result.safeToCutover) process.exitCode = 2;
  } catch (error) { console.error("PostgreSQL verification failed:", (error as Error).message); process.exitCode = 1; }
}
else if (cmd === "db:purge-redis-jobs") {
  if (!isPostgresPrimary()) {
    console.error("Refusing purge: set NVOID_JOBS_STORAGE_MODE=postgres in .env and restart PM2 first.");
    process.exitCode = 1;
  } else if (!process.argv.includes("--confirm=DELETE-REDIS-JOB-DATA")) {
    console.error("Refusing purge: pass --confirm=DELETE-REDIS-JOB-DATA after db:verify reports safeToCutover=true.");
    process.exitCode = 1;
  } else {
    try {
      const removed = await purgeRedisJobData();
      console.log("Removed Redis job records/search indexes only. Queue, scheduler, rate limits, run history and company registry were preserved.");
      console.log(JSON.stringify(removed, null, 2));
    } catch (error) { console.error("Redis job purge failed safely:", (error as Error).message); process.exitCode = 1; }
  }
}
else if (cmd === "status") await status();
else if (cmd === "unresolved") {
  if (isPostgresPrimary()) {
    const r = await getPostgresUnresolved();
    const seen = new Map<string, number>();
    for (const row of r.rows) { const loc = String(row.location?.raw ?? "(empty)").slice(0,45); seen.set(loc, (seen.get(loc) ?? 0) + 1); }
    console.log(`PostgreSQL unresolved-location jobs: ${r.rowCount ?? 0}`);
    console.table([...seen].sort((a,b) => b[1]-a[1]).slice(0,40).map(([location,jobs]) => ({location,jobs})));
  } else {
  // jobs whose country could not be worked out are invisible to country/city filters: show what their location strings look like
  const ids = await redis.zrevrange(k("z", "all"), 0, 39_999), seen = new Map<string, number>();
  let total = 0, remote = 0, none = 0;
  for (let i = 0; i < ids.length; i += 500) for (const r of await redis.mget(ids.slice(i, i + 500).map((id) => k("job", id)))) {
    if (!r) continue; const j = JSON.parse(r); total++;
    if (j._i.cc.length) continue; if (j.remote) { remote++; continue; }
    none++; const loc = (j.location.raw || "(empty)").slice(0, 45); seen.set(loc, (seen.get(loc) ?? 0) + 1);
  }
  console.log(`of the newest ${total} jobs: ${none} have no recognised country (${Math.round((none / Math.max(1, total)) * 100)}%), ${remote} are remote`);
  console.table([...seen].sort((x, y) => y[1] - x[1]).slice(0, 40).map(([location, jobs]) => ({ location, jobs })));
  }
}
else if (cmd === "search") {
  const r = await searchJobs({ title: a[0], location: a[1], limit: 20 });
  console.log(`${r.total} jobs  tiers=${JSON.stringify(r.meta.tiers)}`); console.table(r.jobs.map((j) => ({ title: j.title.slice(0, 40), company: (j.company ?? "").slice(0, 22), where: j.location.raw.slice(0, 26), skills: j.skills.slice(0, 3).join(","), source: j.source.id })));
} else console.log('usage:\n  npm run crawl [-- all]     crawl now: company boards + feeds ("all" adds skill x place searches + discovery)\n  npm run status             which sources work / fail, jobs by source and country  <- send me this output\n  npm run unresolved        jobs with no country: what their locations look like\n  npm run discover           grow the company list (Common Crawl, domains)\n  npm run stats              job totals, country and source counts\n  npm run search -- "java developer" noida\n  npm run db:backfill       copy existing Redis jobs into PostgreSQL (requires NVOID_JOBS_DATABASE_URL)');
await closePostgres();
await redis.quit();
