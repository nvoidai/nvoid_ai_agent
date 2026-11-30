/** Load test: put N synthetic jobs in Redis, then time real queries. Run: npm run bench -- 120000 */
import { spawn } from "node:child_process";
const N = Number(process.argv[2] ?? 120_000);
const url = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6392/0";
const proc = process.env.TEST_REDIS_URL ? undefined : spawn("redis-server", ["--port", "6392", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 600));
Object.assign(process.env, { REDIS_URL: url, REDIS_PREFIX: "nvbench", QUERY_CACHE_SECONDS: "30" });
const { redis, deleteByPrefix } = await import("../src/redis.js");
const { upsertJobs } = await import("../src/store.js");
const { buildStats } = await import("../src/stats.js");
const { searchJobs } = await import("../src/search.js");
const { TITLES, COUNTRIES } = await import("../src/catalog/index.js");
const { SKILLS } = await import("../src/catalog/skills.js");
await deleteByPrefix("nvbench");
const cities = COUNTRIES.flatMap((c) => c.cities.slice(0, 12).map((x) => `${x.name}, ${c.name}`));
const inCities = [...Array(40)].map((_, i) => cities[i % cities.length]);
const rnd = (n: number) => Math.floor(Math.random() * n);
const cos = [...Array(3000)].map((_, i) => `Company ${i}`);
const t0 = Date.now(); let added = 0;
for (let off = 0; off < N; off += 2000) {
  const batch = Array.from({ length: Math.min(2000, N - off) }, (_, i) => {
    const n = off + i, t = TITLES[rnd(TITLES.length)], sk = [SKILLS[rnd(SKILLS.length)].name, SKILLS[rnd(SKILLS.length)].name, SKILLS[rnd(SKILLS.length)].name];
    return { title: t.name, company: cos[rnd(cos.length)], location: n % 5 === 0 ? "Noida, India" : cities[rnd(cities.length)], url: `https://jobs.example.com/${n}`, description: `We need a ${t.name} with ${sk.join(", ")}. Join our team and build great things. You will own features end to end.`, postedAt: new Date(Date.now() - rnd(30) * 86_400_000).toISOString() };
  });
  added += (await upsertJobs(batch, { id: "bench", name: "bench", type: "feed" })).added;
}
const secs = (Date.now() - t0) / 1000;
const st: any = await buildStats();
const mb = st.connection.redis.memoryUsedMb;
console.log(`ingest: ${added} jobs in ${secs.toFixed(1)}s (${Math.round(added / secs)}/s). redis memory: ${mb} MB = ${(mb * 1024 / added).toFixed(1)} KB per job. ${await redis.dbsize()} keys`);
const time = async (label: string, p: Parameters<typeof searchJobs>[0], reps = 1) => {
  const t = process.hrtime.bigint(); let r; for (let i = 0; i < reps; i++) r = await searchJobs(p);
  console.log(`${label.padEnd(54)} ${r!.total.toString().padStart(7)} results   first call ${(Number(process.hrtime.bigint() - t) / 1e6 / reps).toFixed(1)} ms`);
};
await time("no input (all jobs, page 1)", {});
await time("no input, page 500 (deep)", { page: 500 });
await time("java developer + noida (cold)", { title: "java developer", location: "noida" });
await time("Texas + salary 100k-150k USD", { location: "texas", salary: { min: 100000, max: 150000 } });
await time("country=DE, company prefix", { country: "DE", company: "company 1" });
await time("java developer + noida (cached 2nd call, avg of 50)", { title: "java developer", location: "noida" }, 50);
await time("java developer + noida, page 3", { title: "java developer", location: "noida", page: 3 });
await time("developer + Delhi NCR (huge)", { title: "developer", location: "delhi ncr" });
await time("skill=aws + location=bengaluru", { skills: ["aws"], location: "bengaluru" });
await time("accountant, country=US", { title: "accountant", country: "US" });
await time("remote=only python", { title: "python developer", remote: "only" });
await time("nonsense title", { title: "zzzz qqqq" });
await deleteByPrefix("nvbench"); await redis.quit(); proc?.kill();
