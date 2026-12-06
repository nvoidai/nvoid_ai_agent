import { config } from "../config.js";
import { kvSet, query } from "../db.js";
import { claimDue, reschedule, removeTask } from "../queue.js";
import { runTask, seedTasks } from "./tasks.js";

const LEASE_MS = 45 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// web-search tasks are slow by nature (one search at a time, spaced out): they may only use `webConcurrency` slots, so company boards are never starved
const WEB = ["skill|web|%", "discover|web"];
const isWeb = (id: string) => id.startsWith("skill|web|") || id === "discover|web";

export async function recordRun(task: string, startedAt: number, o: { found: number; added: number; status: string }) {
  const entry = { task, at: new Date(startedAt).toISOString(), ms: Date.now() - startedAt, found: o.found, added: o.added, status: o.status };
  const r = await query<{ id: string }>(`INSERT INTO runs (data) VALUES ($1::jsonb) RETURNING id`, [JSON.stringify(entry)]);
  await query(`DELETE FROM runs WHERE id <= $1 - 500`, [r.rows[0].id]); // keep the last 500 runs
  if (o.found > 0 && o.status === "ok" && /^(board|feed|skill|ondemand)\|/.test(task)) await kvSet("crawl:lastok", new Date().toISOString());
}

/** Pull due tasks from the PostgreSQL queue and run them, `workerConcurrency` at a time. Several workers can share one queue (FOR UPDATE SKIP LOCKED). */
export function startWorker(log: (s: string) => void = console.log, opts: { kinds?: string[] } = {}) {
  let stopping = false, inflight = 0, webInflight = 0, lastHb = 0;
  const done = new Set<Promise<void>>();
  let wake: (() => void) | undefined;
  const slotFreed = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });
  const loop = (async () => {
    const seeded = await seedTasks();
    log(`worker: queue ready (${seeded.boards} company boards, ${seeded.matrix} skill x place tasks), concurrency ${config.workerConcurrency}`);
    while (!stopping) {
      if (Date.now() - lastHb > 5000) { lastHb = Date.now(); await kvSet("worker:hb", JSON.stringify({ at: Date.now(), inflight })).catch(() => {}); } // /agent/stats reads this
      const free = config.workerConcurrency - inflight;
      if (free <= 0) { await slotFreed(2000); continue; }          // all slots busy: continue the moment one frees up (not after a fixed sleep)
      let ids: string[] = [];
      try { const now = Date.now(); ids = await claimDue(now, now + LEASE_MS, free, opts.kinds ?? [], webInflight >= config.webConcurrency ? WEB : []); } catch (e) { log("worker: database error " + (e as Error).message); }
      if (!ids.length) { await slotFreed(2000); continue; }        // queue empty: look again in 2 s, or sooner when a task finishes
      for (const id of ids) {
        inflight++; if (isWeb(id)) webInflight++;
        const p = (async () => {
          const t0 = Date.now();
          try {
            const o = await runTask(id);
            if (id.startsWith("ondemand|") || o.drop) await removeTask(id); else await reschedule(id, Date.now() + o.nextMs);
            await recordRun(id, t0, o);
            const secs = (Date.now() - t0) / 1000;
            if (!id.startsWith("skill|") || o.added || secs > config.slowTaskSeconds) log(`task ${id.slice(0, 70)}: ${o.status.slice(0, 80)} (${o.found} seen, ${o.added} new, ${Math.round(secs * 10) / 10}s)${secs > config.slowTaskSeconds ? " SLOW" : ""}`);
          } catch (e) {
            await reschedule(id, Date.now() + 30 * 60_000).catch(() => {});
            log(`task ${id.slice(0, 70)} crashed: ${(e as Error).message}`);
          } finally { inflight--; if (isWeb(id)) webInflight--; wake?.(); }
        })();
        done.add(p); p.finally(() => done.delete(p));
      }
    }
    await Promise.allSettled([...done]);
  })();
  return { stop: async () => { stopping = true; wake?.(); await loop; }, inflight: () => inflight };
}
