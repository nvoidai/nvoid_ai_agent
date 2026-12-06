import { query } from "./db.js";

/** The crawl queue, stored in the `sched` table. Task ids:  board|<company key>  feed|<source>  skill|<source>|<skill>|<geo>  discover|<cc|domains|web>  seed|  sweep|  ondemand|<hash> */
const kindOf = (id: string) => id.slice(0, id.indexOf("|"));

/** Add tasks that do not exist yet (idempotent: running it again never reschedules anything). Returns how many were new. */
export async function addTasks(items: [string, number][]): Promise<number> {
  let n = 0;
  for (let i = 0; i < items.length; i += 2000) {
    const part = items.slice(i, i + 2000);
    const r = await query(`INSERT INTO sched (id, due_at) SELECT * FROM unnest($1::text[], $2::bigint[]) ON CONFLICT (id) DO NOTHING`, [part.map((x) => x[0]), part.map((x) => x[1])]);
    n += r.rowCount ?? 0;
  }
  return n;
}

/** Claim up to `count` due tasks and lease them until `leaseUntil` (visibility timeout): safe with several workers, and a crashed worker's tasks come back. */
export async function claimDue(now: number, leaseUntil: number, count: number, prefixes: string[] = [], exclude: string[] = []): Promise<string[]> {
  const r = await query<{ id: string }>(
    `UPDATE sched SET due_at = $2 WHERE id IN (
       SELECT id FROM sched WHERE due_at <= $1 AND (cardinality($4::text[]) = 0 OR substring(id from 1 for position('|' in id)) = ANY($4::text[]))
       AND NOT (id LIKE ANY($5::text[]))
       ORDER BY due_at LIMIT $3 FOR UPDATE SKIP LOCKED) RETURNING id`, [now, leaseUntil, count, prefixes, exclude]);
  return r.rows.map((x) => x.id);
}
export async function reschedule(id: string, dueAt: number): Promise<void> {
  await query(`INSERT INTO sched (id, due_at) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET due_at = EXCLUDED.due_at`, [id, dueAt]);
}
export async function removeTask(id: string): Promise<void> { await query(`DELETE FROM sched WHERE id = $1`, [id]); }
export async function bumpFails(id: string): Promise<number> { const r = await query<{ fails: number }>(`UPDATE sched SET fails = fails + 1 WHERE id = $1 RETURNING fails`, [id]); return r.rows[0]?.fails ?? 1; }
export async function clearFails(id: string): Promise<void> { await query(`UPDATE sched SET fails = 0 WHERE id = $1 AND fails <> 0`, [id]); }
export async function queueSize(): Promise<number> { return Number((await query(`SELECT count(*) AS n FROM sched`)).rows[0].n); }
export async function dueCount(now = Date.now(), prefixes: string[] = []): Promise<number> {
  return Number((await query(`SELECT count(*) AS n FROM sched WHERE due_at <= $1 AND (cardinality($2::text[]) = 0 OR substring(id from 1 for position('|' in id)) = ANY($2::text[]))`, [now, prefixes])).rows[0].n);
}
/** Make tasks of the given kinds due right now (used by `npm run crawl` and POST /agent/crawl/run). */
export async function forceDue(kinds: string[]): Promise<number> {
  const r = await query(`UPDATE sched SET due_at = $1 WHERE substring(id from 1 for position('|' in id) - 1) = ANY($2::text[])`, [Date.now(), kinds]);
  return r.rowCount ?? 0;
}
export { kindOf };
