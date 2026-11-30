import { config } from "../config.js";
import { k, redis } from "../redis.js";
import { runTask, seedTasks, SCHED } from "./tasks.js";

const LEASE_MS = 45 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function recordRun(task: string, startedAt: number, o: { found: number; added: number; status: string }) {
  const entry = JSON.stringify({ task, at: new Date(startedAt).toISOString(), ms: Date.now() - startedAt, found: o.found, added: o.added, status: o.status });
  await redis.lpush(k("runs"), entry); await redis.ltrim(k("runs"), 0, 199);
  if (o.found > 0 && o.status === "ok" && /^(board|feed|skill|ondemand)\|/.test(task)) await redis.set(k("crawl", "lastok"), new Date().toISOString());
}

/** Pull due tasks from the Redis queue and run them, `workerConcurrency` at a time. Several workers can share one queue. */
export function startWorker(log: (s: string) => void = console.log, opts: { kinds?: string[] } = {}) {
  let stopping = false, inflight = 0;
  const done = new Set<Promise<void>>();
  const loop = (async () => {
    const seeded = await seedTasks();
    log(`worker: queue ready (${seeded.boards} company boards, ${seeded.matrix} skill x place tasks), concurrency ${config.workerConcurrency}`);
    while (!stopping) {
      await redis.set(k("worker", "hb"), JSON.stringify({ at: Date.now(), inflight }), "EX", 120).catch(() => {}); // /agent/stats reads this
      const free = config.workerConcurrency - inflight;
      let ids: string[] = [];
      if (free > 0) { try { const now = Date.now(); ids = await redis.claimDue(SCHED(), now, now + LEASE_MS, free, (opts.kinds ?? []).join(",")); } catch (e) { log("worker: redis error " + (e as Error).message); } }
      if (!ids.length) { await sleep(2000); continue; }
      for (const id of ids) {
        inflight++;
        const p = (async () => {
          const t0 = Date.now();
          try {
            const o = await runTask(id);
            if (id.startsWith("ondemand|") || o.drop) await redis.zrem(SCHED(), id); else await redis.zadd(SCHED(), Date.now() + o.nextMs, id);
            await recordRun(id, t0, o);
            if (!id.startsWith("skill|") || o.added) log(`task ${id.slice(0, 70)}: ${o.status.slice(0, 80)} (${o.found} seen, ${o.added} new, ${Date.now() - t0}ms)`);
          } catch (e) {
            await redis.zadd(SCHED(), Date.now() + 30 * 60_000, id).catch(() => {});
            log(`task ${id.slice(0, 70)} crashed: ${(e as Error).message}`);
          } finally { inflight--; }
        })();
        done.add(p); p.finally(() => done.delete(p));
      }
    }
    await Promise.allSettled([...done]);
  })();
  return { stop: async () => { stopping = true; await loop; }, inflight: () => inflight };
}
