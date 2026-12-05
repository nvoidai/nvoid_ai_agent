import { config } from "./config.js";
import { bumpCounters, query, withTx } from "./db.js";
import { buildJob, isRejected } from "./indexing.js";
import { mirrorDelete, mirrorUpsert } from "./postgres.js";
import type { RawJob, SourceRef, StoredJob } from "./types.js";

/**
 * Jobs live in the `jobs` table (see db.ts): `data` is the full record, the other columns are what the search filters on
 * (title words, city, region, country, skill, state, type, mode, level, pay range ...) with GIN / btree indexes.
 * CRUD:  create/update = upsertJobs   read = getStored / getDescription / searchJobs   delete = removeJob / reconcileBoard / sweepExpired
 */
type Row = {
  id: string; data: StoredJob; description: string | null; hash: string; dk: string; ck: string | null; co: string; src: string;
  ts: number; last_seen: number; added_at: number; tok: string[]; loc: string[]; city: string[]; region: string[]; ccs: string[]; skill: string[];
  state: string; job_type: string; work_mode: string; level: string; remote: boolean; in_remote: string[]; sal_cur: string; sal_min: number | null; sal_max: number | null;
};
const toRow = (job: StoredJob, hash: string, description: string, now: number): Row => {
  const i = job._i;
  return {
    id: job.id, data: job, description: config.storeDescription && description ? description : null, hash, dk: i.dk, ck: i.ck ?? null, co: i.co ?? "", src: i.src,
    ts: i.ts, last_seen: now, added_at: Date.parse(job.firstSeen) || now,
    tok: i.tok, loc: i.loc, city: i.city, region: i.region, ccs: i.cc, skill: i.skill,
    state: i.st ?? "", job_type: i.jt ?? "", work_mode: i.wm ?? "", level: i.lv ?? "", remote: !!job.remote, in_remote: i.ir ?? [],
    sal_cur: i.sal?.cur ?? "", sal_min: i.sal?.min ?? null, sal_max: i.sal?.max ?? null,
  };
};
const COLS = "id data description hash dk ck co src ts last_seen added_at tok loc city region ccs skill state job_type work_mode level remote in_remote sal_cur sal_min sal_max".split(" ");
const TYPES = "text jsonb text text text text text text bigint bigint bigint text[] text[] text[] text[] text[] text[] text text text text boolean text[] text bigint bigint".split(" ");
const SET_ON_CONFLICT = COLS.filter((c) => c !== "id" && c !== "added_at").map((c) => `${c} = EXCLUDED.${c}`).join(", "); // added_at keeps the moment WE first found the job

type Executor = { query: (sql: string, params?: any[]) => Promise<{ rowCount: number | null }> };
async function writeRows(db: Executor, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 200) {
    await db.query(
      `INSERT INTO jobs (${COLS.join(", ")}) SELECT ${COLS.join(", ")} FROM jsonb_to_recordset($1::jsonb) AS x(${COLS.map((c, n) => `${c} ${TYPES[n]}`).join(", ")})
       ON CONFLICT (id) DO UPDATE SET ${SET_ON_CONFLICT}`, [JSON.stringify(rows.slice(i, i + 200))]);
  }
}

export interface UpsertResult { added: number; updated: number; touched: number; duplicates: number; invalid: number; rejected: number; rejections: Record<string, number>; ids: string[] }
const BATCH = 400;

/** CREATE / UPDATE: normalise, clean, de-duplicate and store crawled jobs. Unchanged jobs are only marked as seen. */
export async function upsertJobs(raws: RawJob[], source: SourceRef, ctx: { company?: string; ck?: string } = {}): Promise<UpsertResult> {
  const res: UpsertResult = { added: 0, updated: 0, touched: 0, duplicates: 0, invalid: 0, rejected: 0, rejections: {}, ids: [] };
  for (let off = 0; off < raws.length; off += BATCH) {
    const now = Date.now();
    const built: { job: StoredJob; hash: string; description: string }[] = [];
    const seen = new Set<string>(), seenDk = new Set<string>();
    for (const r of raws.slice(off, off + BATCH)) {
      const b = buildJob(r, source, ctx, now);
      if (!b) { res.invalid++; continue; }
      if (isRejected(b)) { res.rejected++; res.rejections[b.reject] = (res.rejections[b.reject] ?? 0) + 1; continue; }
      if (seen.has(b.job.id)) continue; seen.add(b.job.id);
      if (seenDk.has(b.job._i.dk)) { res.duplicates++; continue; } // same employer + title + place twice inside one crawl
      seenDk.add(b.job._i.dk); built.push(b);
    }
    if (!built.length) continue;
    // phase 1: what do we already know? (by id, and by the cross-source duplicate key)
    const byId = new Map((await query<{ id: string; hash: string; first: string }>(`SELECT id, hash, data->>'firstSeen' AS first FROM jobs WHERE id = ANY($1::text[])`, [built.map((b) => b.job.id)])).rows.map((r) => [r.id, r]));
    const byDk = new Map((await query<{ dk: string; id: string }>(`SELECT DISTINCT ON (dk) dk, id FROM jobs WHERE dk = ANY($1::text[])`, [built.map((b) => b.job._i.dk)])).rows.map((r) => [r.dk, r.id]));
    // phase 2: decide
    const touch: string[] = [], touchDup: string[] = [], write: Row[] = [], mirrored: StoredJob[] = [];
    for (const b of built) {
      const { job } = b, old = byId.get(job.id), dkId = byDk.get(job._i.dk);
      res.ids.push(job.id);
      if (old && old.hash === b.hash) { touch.push(job.id); mirrored.push(job); res.touched++; continue; }
      if (old) { job.firstSeen = old.first ?? job.firstSeen; write.push(toRow(job, b.hash, b.description, now)); mirrored.push(job); res.updated++; continue; } // content changed (title/location/date): rewrite its row and index columns
      if (dkId && dkId !== job.id) { touchDup.push(dkId); res.duplicates++; continue; }                                                                          // the same job already came from another source
      write.push(toRow(job, b.hash, b.description, now)); mirrored.push(job); res.added++;
    }
    await withTx(async (c) => {
      if (touch.length) await c.query(`UPDATE jobs SET last_seen = $2, ck = COALESCE($3, ck) WHERE id = ANY($1::text[])`, [touch, now, ctx.ck ?? null]);
      if (touchDup.length) await c.query(`UPDATE jobs SET last_seen = $2 WHERE id = ANY($1::text[])`, [touchDup, now]);
      await writeRows(c, write);
    });
    await mirrorUpsert(mirrored); // best effort, after the primary write has committed
  }
  if (res.duplicates || res.rejected) { // counted so /agent/stats can show how much junk and how many repeats were kept out
    await bumpCounters({ duplicates: res.duplicates, ...Object.fromEntries(Object.entries(res.rejections).map(([why, n]) => [`rejected:${why}`, n])) });
  }
  return res;
}

/** READ: the full text of a job. */
export async function getDescription(id: string): Promise<string | null> {
  return (await query<{ description: string | null }>(`SELECT description FROM jobs WHERE id = $1`, [id])).rows[0]?.description ?? null;
}
/** READ: one job with its index references. */
export async function getStored(id: string): Promise<StoredJob | null> {
  return (await query<{ data: StoredJob }>(`SELECT data FROM jobs WHERE id = $1`, [id])).rows[0]?.data ?? null;
}
/** DELETE one job. */
export async function removeJob(id: string): Promise<boolean> {
  const r = await query(`DELETE FROM jobs WHERE id = $1`, [id]);
  await mirrorDelete([id]);
  return (r.rowCount ?? 0) > 0;
}

/** After a COMPLETE crawl of one company board: anything it no longer lists has been closed, remove it now. */
export async function reconcileBoard(ck: string, seen: Set<string>): Promise<number> {
  const r = await query<{ id: string }>(`DELETE FROM jobs WHERE ck = $1 AND NOT (id = ANY($2::text[])) RETURNING id`, [ck, [...seen]]);
  await mirrorDelete(r.rows.map((x) => x.id));
  return r.rowCount ?? 0;
}
/** Safety net: remove jobs that no crawl has seen for EXPIRE_AFTER_DAYS (sources that vanished, closed pages...). */
export async function sweepExpired(): Promise<number> {
  const cutoff = Date.now() - config.expireAfterDays * 86_400_000;
  let n = 0;
  for (;;) {
    const r = await query<{ id: string }>(`DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE last_seen < $1 LIMIT 500) RETURNING id`, [cutoff]);
    if (!r.rows.length) return n;
    await mirrorDelete(r.rows.map((x) => x.id)); n += r.rows.length;
  }
}

export async function jobCount(): Promise<number> { return Number((await query(`SELECT count(*) AS n FROM jobs`)).rows[0].n); }
