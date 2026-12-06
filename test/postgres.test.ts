/**
 * PostgreSQL CRUD, queue and mirror test (real database, throw-away schema; see test/helpers.ts).
 *   create/update  upsertJobs        read  getStored / getDescription / searchJobs        delete  removeJob / reconcileBoard / sweepExpired
 *   queue          addTasks / claimDue (two workers never get the same task) / reschedule / forceDue
 *   mirror         the optional agent_jobs copy is kept in the public job shape (best effort)
 */
import { useTestDb } from "./helpers.js";
useTestDb("crud");

const db = await import("../src/db.js");
const { config } = await import("../src/config.js");
const { upsertJobs, getStored, getDescription, removeJob, reconcileBoard, sweepExpired, jobCount } = await import("../src/store.js");
const { searchJobs, clearSearchCache } = await import("../src/search.js");
const { addTasks, claimDue, reschedule, forceDue, queueSize } = await import("../src/queue.js");
const { upsertCompany, getCompany, listCompanies, deleteCompany, markCrawled } = await import("../src/registry.js");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`); if (!ok) failed++; };
const src = { id: "crud", name: "CRUD test", type: "feed" };
const now = new Date().toISOString();
const raw = (n: number, extra: Record<string, unknown> = {}) => ({ title: "Java Developer", company: `Crud Co ${n}`, location: "Noida, Uttar Pradesh, India", url: `https://crud.test/${n}`, description: `We are hiring a Java Developer #${n}. Salary: ₹12-18 LPA.`, postedAt: now, ...extra });

await db.dropSchema();
await Promise.all([db.ensureSchema(), db.ensureSchema(), db.ensureSchema()]);
check("schema is created, and creating it again (even at the same time) is harmless", (await db.query("SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = $1", [db.SCHEMA])).rows[0].n >= 8);

// ---------------- CREATE
const r1 = await upsertJobs([raw(1), raw(2), raw(3)], src, { ck: "board:a" });
check("create: 3 jobs inserted", r1.added === 3 && (await jobCount()) === 3, JSON.stringify(r1));
const id1 = r1.ids[0];

// ---------------- READ
const j = await getStored(id1);
check("read: one job by id, with its index references", j?.title === "Java Developer" && j._i.cc.includes("IN") && j._i.city.length > 0 && j.salary?.currency === "INR", JSON.stringify(j?.salary));
check("read: the full text is stored apart from the record", (await getDescription(id1))?.includes("Java Developer #1") === true && (await getDescription("0000000000000000")) === null);
clearSearchCache();
const found = await searchJobs({ title: "java developer", location: "noida", live: true });
check("read: search by title + city finds them, newest first", found.total === 3 && found.jobs.length === 3 && found.meta.tiers.exact === 3);
check("read: search by company prefix and by salary range", (await searchJobs({ company: "crud co", live: true })).total === 3 && (await searchJobs({ country: "IN", salary: { min: 1_000_000, max: 2_000_000 }, live: true })).total === 3 && (await searchJobs({ country: "IN", salary: { min: 5_000_000 }, live: true })).total === 0);

// ---------------- UPDATE
const same = await upsertJobs([raw(1)], src, { ck: "board:a" });
check("update: the same job again is only 'touched' (no rewrite, no duplicate)", same.added === 0 && same.updated === 0 && same.touched === 1 && (await jobCount()) === 3, JSON.stringify(same));
const before = await db.query("SELECT added_at, data->>'firstSeen' AS fs FROM jobs WHERE id = $1", [id1]);
await new Promise((r) => setTimeout(r, 15));
const changed = await upsertJobs([raw(1, { description: "We are hiring a Java Developer #1. Salary: ₹20-30 LPA. Spring Boot and AWS." })], src, { ck: "board:a" });
const after = await db.query("SELECT added_at, data->>'firstSeen' AS fs FROM jobs WHERE id = $1", [id1]);
const upd = await getStored(id1);
check("update: changed content is rewritten, first-seen / added-at are kept", changed.updated === 1 && changed.added === 0 && upd?.salary?.min === 2_000_000 && upd.skills.includes("aws") && after.rows[0].added_at === before.rows[0].added_at && after.rows[0].fs === before.rows[0].fs && (await jobCount()) === 3, JSON.stringify([changed, upd?.salary]));
check("update: search sees the new pay and skills at once", (await searchJobs({ country: "IN", salary: { min: 2_500_000 }, live: true })).total === 1 && (await searchJobs({ skills: ["aws"], live: true })).total === 1);
const dup = await upsertJobs([raw(99, { company: "Crud Co 2", url: "https://other-site.test/crud-2" })], { id: "other", name: "Other", type: "feed" });
check("update: the same employer + title + place from another site is a duplicate, not a second row", dup.duplicates === 1 && dup.added === 0 && (await jobCount()) === 3, JSON.stringify(dup));
const bad = await upsertJobs([{ title: "x", url: "nope" } as any, raw(7, { description: "Pay a registration fee of $99 to get this job" })], src);
check("create: junk and scams are refused and counted", bad.invalid === 1 && bad.rejected === 1 && (await jobCount()) === 3 && (await db.getCounters())["rejected:pay-to-work"] === 1, JSON.stringify(bad));

// ---------------- DELETE
check("delete: one job by id", (await removeJob(r1.ids[2])) === true && (await removeJob(r1.ids[2])) === false && (await getStored(r1.ids[2])) === null && (await jobCount()) === 2);
const closedBy = await reconcileBoard("board:a", new Set([id1]));
check("delete: a board that no longer lists a job closes it", closedBy === 1 && (await jobCount()) === 1 && (await getStored(id1)) !== null, String(closedBy));
await db.query("UPDATE jobs SET last_seen = $1 WHERE id = $2", [Date.now() - 40 * 86_400_000, id1]);
check("delete: jobs no crawl has seen for EXPIRE_AFTER_DAYS are swept", (await sweepExpired()) === 1 && (await jobCount()) === 0);

// ---------------- companies
const co = await upsertCompany({ name: "Acme Corp", careersUrl: "https://acme.test/careers" });
await upsertCompany({ name: "Acme Corp", locations: ["Delhi"] });
await markCrawled(co.key, "ok", 5);
const got = await getCompany(co.key);
check("companies: create, merge-update, mark crawled, read", got?.careersUrl === "https://acme.test/careers" && got.locations?.[0] === "Delhi" && got.lastStatus === "ok" && got.jobCount === 5 && (await listCompanies()).length === 1);
check("companies: delete", (await deleteCompany(co.key)) === true && (await getCompany(co.key)) === null);

// ---------------- queue
const ids = Array.from({ length: 30 }, (_, i) => `board|q${i}`);
check("queue: adding is idempotent", (await addTasks(ids.map((id) => [id, 0] as [string, number]))) === 30 && (await addTasks(ids.map((id) => [id, 0] as [string, number]))) === 0 && (await queueSize()) === 30);
const [a, b] = await Promise.all([claimDue(Date.now(), Date.now() + 60_000, 20), claimDue(Date.now(), Date.now() + 60_000, 20)]);
check("queue: two workers claiming at once never get the same task", a.length + b.length === 30 && new Set([...a, ...b]).size === 30, `${a.length}+${b.length}`);
check("queue: a leased task is not handed out again until its lease ends", (await claimDue(Date.now(), Date.now() + 60_000, 5)).length === 0);
await reschedule(a[0], 1); await addTasks([["skill|x|y|all", 0]]);
check("queue: a worker limited to some kinds only gets those", (await claimDue(Date.now(), Date.now() + 1000, 5, ["skill|"])).every((x) => x.startsWith("skill|")) && (await claimDue(Date.now(), Date.now() + 1000, 5, ["board|"])).join() === a[0]);
check("queue: forceDue makes a kind due now", (await forceDue(["board"])) === 30 && (await db.query("SELECT count(*) AS n FROM sched WHERE due_at <= $1 AND id LIKE 'board|%'", [Date.now()])).rows[0].n === "30");

await addTasks([["skill|web|java|IN:noida", 0], ["discover|web", 0], ["skill|himalayas|java|all", 0]]);
check("queue: web-search tasks can be held back so they never take every worker slot", (await claimDue(Date.now(), Date.now() + 1000, 10, ["skill|", "discover|"], ["skill|web|%", "discover|web"])).join() === "skill|himalayas|java|all" && (await claimDue(Date.now(), Date.now() + 1000, 10, ["skill|", "discover|"], [])).length === 2);

// ---------------- rate limit table
const rl = async () => Number((await db.query(`INSERT INTO rate_limit (id, bucket, n) VALUES ('k', 1, 1) ON CONFLICT (id, bucket) DO UPDATE SET n = rate_limit.n + 1 RETURNING n`)).rows[0].n);
check("rate limit: the counter goes up per call", (await rl()) === 1 && (await rl()) === 2);

// ---------------- mirror: the optional public-shape copy lives in its OWN table (agent_jobs), never in `jobs`
const MIRROR = `"${db.SCHEMA}"."${config.mirrorTable}"`;
try {
  config.mirrorAgentJobs = true;
  const m = await upsertJobs([raw(21), raw(22)], src);
  const rows = (await db.query(`SELECT id, location->>'country' AS country, salary->>'currency' AS cur, skills @> '["java"]'::jsonb AS java FROM ${MIRROR} WHERE id = ANY($1::text[])`, [m.ids])).rows;
  check("mirror: new jobs also land in the agent_jobs table in the public shape", rows.length === 2 && rows.every((r) => r.country === "IN" && r.cur === "INR" && r.java === true), JSON.stringify(rows));
  check("mirror: the main jobs table is untouched by it (still 2 jobs there)", (await db.query("SELECT count(*) AS n FROM jobs WHERE id = ANY($1::text[])", [m.ids])).rows[0].n === "2");
  await removeJob(m.ids[0]);
  check("mirror: deleting a job deletes it from the mirror only once, and the other job stays in both", (await db.query(`SELECT 1 FROM ${MIRROR} WHERE id = $1`, [m.ids[0]])).rowCount === 0 && (await db.query(`SELECT 1 FROM ${MIRROR} WHERE id = $1`, [m.ids[1]])).rowCount === 1 && (await getStored(m.ids[1])) !== null);
  await db.query(`DROP TABLE ${MIRROR}`);
  const down = await upsertJobs([raw(23)], src);
  check("mirror: a broken mirror never stops crawling (the primary write still succeeds)", down.added === 1 && (await getStored(down.ids[0])) !== null);
} finally {
  config.mirrorAgentJobs = false;
}

await db.dropSchema();
console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
await db.closeDb();
process.exit(failed ? 1 : 0);
