import { config } from "./config.js";
import { buildStats } from "./stats.js";
import { closeDb, ensureSchema, query } from "./db.js";
import { searchJobs } from "./search.js";
import { runDiscovery } from "./discover/index.js";
import { listCompanies, loadSeedFile } from "./registry.js";
import { dueCount, forceDue } from "./queue.js";
import { seedTasks, syncBoardTasks } from "./worker/tasks.js";
import { startWorker } from "./worker/worker.js";

const [cmd, ...a] = process.argv.slice(2);
await ensureSchema();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function status() {
  const runs = (await query<{ data: { task: string; status: string; found: number; added: number } }>(`SELECT data FROM runs ORDER BY id DESC LIMIT 500`)).rows.map((r) => r.data);
  const group = (t: string) => { const [type, rest] = [t.slice(0, t.indexOf("|")), t.slice(t.indexOf("|") + 1)]; return type === "board" ? `board (${rest.split(":")[0]})` : type === "skill" ? `skill|${rest.split("|")[0]}` : t; };
  const g = new Map<string, { ok: number; err: number; found: number; added: number; sample?: string }>();
  for (const r of runs) { const x = g.get(group(r.task)) ?? { ok: 0, err: 0, found: 0, added: 0 }; if (r.status.startsWith("error")) { x.err++; x.sample ??= r.status.slice(0, 90); } else x.ok++; x.found += r.found; x.added += r.added; g.set(group(r.task), x); }
  console.log(`last ${runs.length} tasks, by source:`);
  console.table([...g].map(([source, x]) => ({ source, ok: x.ok, errors: x.err, jobsSeen: x.found, jobsNew: x.added, firstError: x.sample ?? "" })));
  // where does the time go? (the last 500 task runs)
  const timed = (await query<{ data: { task: string; ms: number; status: string; found: number } }>(`SELECT data FROM runs ORDER BY id DESC LIMIT 500`)).rows.map((r) => r.data);
  const kind = (t: string) => { const [a, b] = t.split("|"); return a === "board" ? "board" : a === "skill" ? `skill|${b}` : a === "discover" ? t : a; };
  const tk = new Map<string, { n: number; ms: number; max: number }>();
  for (const r of timed) { const x = tk.get(kind(r.task)) ?? { n: 0, ms: 0, max: 0 }; x.n++; x.ms += r.ms; x.max = Math.max(x.max, r.ms); tk.set(kind(r.task), x); }
  console.log("\ntime per task type (last 500 runs):"); console.table([...tk].sort((a, b) => b[1].ms - a[1].ms).map(([type, x]) => ({ type, runs: x.n, avgSeconds: Math.round(x.ms / x.n / 100) / 10, maxSeconds: Math.round(x.max / 100) / 10, totalMinutes: Math.round(x.ms / 6000) / 10 })));
  console.log("slowest tasks:"); console.table([...timed].sort((a, b) => b.ms - a.ms).slice(0, 8).map((r) => ({ task: r.task.slice(0, 60), seconds: Math.round(r.ms / 100) / 10, jobs: r.found, status: r.status.slice(0, 50) })));
  const why = new Map<string, number>(); for (const r of timed) if (r.status.startsWith("error")) { const k2 = r.status.replace(/[0-9a-f]{8,}|\d+/g, "#").slice(0, 70); why.set(k2, (why.get(k2) ?? 0) + 1); }
  if (why.size) { console.log("most common errors:"); console.table([...why].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([error, runs]) => ({ error, runs }))); }
  const cos = await listCompanies(), by: Record<string, number> = {};
  for (const c of cos) by[c.atsType ?? (c.careersUrl ? "career-page" : "not probed yet")] = (by[c.atsType ?? (c.careersUrl ? "career-page" : "not probed yet")] ?? 0) + 1;
  console.log("company boards by type:", JSON.stringify(by), "| no public job board found:", cos.filter((c) => c.lastStatus?.startsWith("no public")).length);
  const s: any = await buildStats(); console.log(`jobs in postgres: ${s.totals?.jobs}, database size ${s.connection?.postgres?.databaseSizeMb} MB\nby country: ${JSON.stringify(Object.fromEntries((s.countries ?? []).map((c: any) => [c.code, c.jobs])))}\nby source: ${JSON.stringify(Object.fromEntries((s.sources ?? []).map((x: any) => [x.id, x.jobs])))}`);
}

if (cmd === "crawl") {
  // npm run crawl          -> company boards + feeds, then it stops by itself
  // npm run crawl -- all   -> also every skill x place search and company discovery (long)
  const all = a[0] === "all";
  const kinds = all ? ["board", "feed", "skill", "discover"] : ["board", "feed"], prefixes = kinds.map((x) => x + "|");
  await seedTasks(); console.log(`forced ${await forceDue(kinds)} tasks (${kinds.join(", ")}) to run now. Ctrl+C is safe: the queue lives in PostgreSQL and continues next time.`);
  const w = startWorker(() => {}, { kinds: prefixes });
  const left = () => dueCount(Date.now(), prefixes);
  let idle = 0, tick = 0;
  for (;;) {
    await sleep(4000);
    const n = await left(); idle = n === 0 && w.inflight() === 0 ? idle + 1 : 0;
    if (++tick % 4 === 0) { const s: any = await buildStats(); console.log(`${new Date().toLocaleTimeString()}  jobs in postgres: ${s.totals?.jobs}  | tasks waiting: ${n}, running: ${w.inflight()}  | db ${s.connection?.postgres?.databaseSizeMb} MB`); }
    if (idle >= 3) break;
  }
  await w.stop(); console.log("\nfinished.\n"); await status();
} else if (cmd === "discover") {
  console.log(`${await loadSeedFile()} companies from ${config.companiesFile}`);
  console.log(await runDiscovery({ log: console.log })); console.log(`${await syncBoardTasks()} company boards queued`);
} else if (cmd === "stats") console.log(JSON.stringify(await buildStats(), null, 2));
else if (cmd === "status") await status();
else if (cmd === "unresolved") {
  // jobs whose country could not be worked out are invisible to country/city filters: show what their location strings look like
  const rows = (await query<{ data: any }>(`SELECT data FROM jobs ORDER BY ts DESC LIMIT 40000`)).rows, seen = new Map<string, number>();
  let total = 0, remote = 0, none = 0;
  for (const { data: j } of rows) {
    total++;
    if (j._i.cc.length) continue; if (j.remote) { remote++; continue; }
    none++; const loc = (j.location.raw || "(empty)").slice(0, 45); seen.set(loc, (seen.get(loc) ?? 0) + 1);
  }
  console.log(`of the newest ${total} jobs: ${none} have no recognised country (${Math.round((none / Math.max(1, total)) * 100)}%), ${remote} are remote`);
  console.table([...seen].sort((x, y) => y[1] - x[1]).slice(0, 40).map(([location, jobs]) => ({ location, jobs })));
}
else if (cmd === "search") {
  const r = await searchJobs({ title: a[0], location: a[1], limit: 20 });
  console.log(`${r.total} jobs  tiers=${JSON.stringify(r.meta.tiers)}`); console.table(r.jobs.map((j) => ({ title: j.title.slice(0, 40), company: (j.company ?? "").slice(0, 22), where: j.location.raw.slice(0, 26), skills: j.skills.slice(0, 3).join(","), source: j.source.id })));
} else console.log('usage:\n  npm run crawl [-- all]     crawl now: company boards + feeds ("all" adds skill x place searches + discovery)\n  npm run status             which sources work / fail, jobs by source and country  <- send me this output\n  npm run unresolved        jobs with no country: what their locations look like\n  npm run discover           grow the company list (Common Crawl, domains)\n  npm run stats              what is in PostgreSQL\n  npm run search -- "java developer" noida');
await closeDb();
