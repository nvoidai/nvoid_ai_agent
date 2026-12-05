import { gunzipSync, gzipSync } from "node:zlib";
import type { ChainableCommander } from "ioredis";
import { config } from "./config.js";
import { buildJob, isRejected } from "./indexing.js";
import { k, redis } from "./redis.js";
import {
  clearRedisJobIdentity, countPostgresJobs, deletePostgresJob, getPostgresDescription, getPostgresStoredJob,
  isPostgresPrimary, reconcilePostgresBoard, sweepPostgresExpired, upsertPostgresCrawlJobs,
} from "./postgres.js";
import type { RawJob, SourceRef, StoredJob } from "./types.js";

/** Redis layout (all keys prefixed, see k()):
 *   job:{id}            JSON record               z:all / z:lastseen   every job, scored by posted time / last crawl time
 *   z:tok:{word}        title words               z:skill:{slug}       skills        z:co:{company}   company
 *   z:city:{cc:city}    city      z:region:{cc:region}  nearby cities    z:cc:{CC} country    z:loc:{word} free location words
 *   z:remote / z:src:{id}   remote jobs / jobs by source
 *   jh (id -> content hash)  dk (company|title|city -> id, cross-source dedupe)  cos:{board} (job ids of one company board) */
const zkeys = (j: StoredJob): string[] => {
  const i = j._i;
  return [k("z", "all"), k("z", "lastseen"), k("z", "src", i.src),
    ...(i.co ? [k("z", "co", i.co)] : []), ...(j.remote ? [k("z", "remote")] : []),
    ...i.tok.map((t) => k("z", "tok", t)), ...i.loc.map((t) => k("z", "loc", t)), ...i.city.map((c) => k("z", "city", c)),
    ...i.region.map((r) => k("z", "region", r)), ...i.cc.map((c) => k("z", "cc", c)), ...i.skill.map((s) => k("z", "skill", s)),
    // facets (older records have none of these: every field is optional)
    ...(i.st ? [k("z", "state", i.st)] : []), ...(i.jt ? [k("z", "type", i.jt)] : []), ...(i.wm ? [k("z", "mode", i.wm)] : []), ...(i.lv ? [k("z", "level", i.lv)] : []),
    ...(i.ir ?? []).map((c) => k("z", "inremote", c))];
};

/** Everything besides the plain id sets: pay range (scored by the amount, for the salary filter), the full text, and the per-country state/city lists for /agent/stats. */
const writeExtras = (p: ChainableCommander, j: StoredJob, description: string, isNew = false) => {
  const i = j._i;
  if (isNew) p.zadd(k("z", "added"), Date.parse(j.firstSeen), j.id); // when we first found it: what "new since your last visit" means
  if (i.sal) p.zadd(k("z", "smin", i.sal.cur), i.sal.min, j.id).zadd(k("z", "smax", i.sal.cur), i.sal.max, j.id);
  if (config.storeDescription && description) p.set(k("jd", j.id), gzipSync(description));
  const cc = j.location.countryCode;
  if (cc && i.st) p.sadd(k("meta", "states", cc), i.st);
  for (const c of i.city) p.sadd(k("meta", "cities", c.split(":")[0]), c);
};
const removeExtras = (p: ChainableCommander, j: StoredJob) => { p.zrem(k("z", "added"), j.id); if (j._i.sal) p.zrem(k("z", "smin", j._i.sal.cur), j.id).zrem(k("z", "smax", j._i.sal.cur), j.id); p.del(k("jd", j.id)); };

export interface UpsertResult { added: number; updated: number; touched: number; duplicates: number; invalid: number; rejected: number; rejections: Record<string, number>; ids: string[] }
const BATCH = 400;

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

    // PostgreSQL-primary mode: job records and search indexes are no longer stored in Redis.
    // Redis remains the control plane for the task queue, worker heartbeat, rate limits and run history.
    if (isPostgresPrimary()) {
      const pg = await upsertPostgresCrawlJobs(built.map((item) => ({
        job: item.job, description: item.description, hash: item.hash,
      })));
      res.added += pg.added;
      res.updated += pg.updated;
      res.touched += pg.touched;
      res.duplicates += pg.duplicates;
      res.ids.push(...pg.ids);
      await clearRedisJobIdentity(pg.ids);
      continue;
    }

    // Mirror mode: retain Redis indexes while the PostgreSQL backfill is being verified.
    // phase 1: what do we already know?
    const p1 = redis.pipeline();
    for (const { job } of built) { p1.hget(k("jh"), job.id); p1.hget(k("dk"), job._i.dk); }
    const known = (await p1.exec())!.map((r) => r[1] as string | null);
    // phase 2: write
    const p2 = redis.pipeline();
    const replace: { job: StoredJob; hash: string; description: string }[] = [];
    const postgresBatch: { job: StoredJob; description: string; hash: string }[] = [];
    built.forEach((b, i) => {
      const oldHash = known[i * 2], dkId = known[i * 2 + 1], { job } = b;
      res.ids.push(job.id);
      if (oldHash === b.hash) { p2.zadd(k("z", "lastseen"), now, job.id); if (job._i.ck) p2.sadd(k("cos", job._i.ck), job.id); postgresBatch.push(b); res.touched++; return; }
      if (oldHash) { replace.push(b); postgresBatch.push(b); return; }
      if (dkId && dkId !== job.id) { p2.zadd(k("z", "lastseen"), "XX", now, dkId); res.duplicates++; return; }
      p2.set(k("job", job.id), JSON.stringify(job)).hset(k("jh"), job.id, b.hash).hset(k("dk"), job._i.dk, job.id);
      for (const key of zkeys(job)) p2.zadd(key, key === k("z", "lastseen") ? now : job._i.ts, job.id);
      if (job._i.ck) p2.sadd(k("cos", job._i.ck), job.id);
      p2.sadd(k("meta", "sources"), job._i.src);
      for (const c of job._i.cc) p2.sadd(k("meta", "countries"), c);
      writeExtras(p2, job, b.description, true);
      postgresBatch.push(b);
      res.added++;
    });
    await p2.exec();
    for (const b of replace) { // content changed (title/location/date): rebuild its index entries
      const old = await getStored(b.job.id);
      if (old) await removeJob(b.job.id, { keepCompanySet: true });
      b.job.firstSeen = old?.firstSeen ?? b.job.firstSeen;
      const p = redis.pipeline().set(k("job", b.job.id), JSON.stringify(b.job)).hset(k("jh"), b.job.id, b.hash).hset(k("dk"), b.job._i.dk, b.job.id);
      for (const key of zkeys(b.job)) p.zadd(key, key === k("z", "lastseen") ? now : b.job._i.ts, b.job.id);
      if (b.job._i.ck) p.sadd(k("cos", b.job._i.ck), b.job.id);
      writeExtras(p, b.job, b.description);
      await p.exec(); res.updated++;
    }
    // PostgreSQL is an opt-in mirror. If configured, a write failure throws so
    // the existing worker retries the ingestion task; Redis remains intact.
    if (postgresBatch.length) await upsertPostgresCrawlJobs(postgresBatch);
  }
  if (res.duplicates || res.rejected) { // counted so /agent/stats can show how much junk and how many repeats were kept out
    const p = redis.pipeline(); if (res.duplicates) p.hincrby(k("stat"), "duplicates", res.duplicates);
    for (const [why, n] of Object.entries(res.rejections)) p.hincrby(k("stat"), `rejected:${why}`, n);
    await p.exec();
  }
  return res;
}

/** The full text of a job (kept gzipped, separate from the search record). */
export async function getDescription(id: string): Promise<string | null> {
  if (isPostgresPrimary()) return getPostgresDescription(id);
  const b = await redis.getBuffer(k("jd", id)); if (!b) return null;
  try { return gunzipSync(b).toString("utf8"); } catch { return null; }
}
export async function getStored(id: string): Promise<StoredJob | null> {
  if (isPostgresPrimary()) return getPostgresStoredJob(id);
  const s = await redis.get(k("job", id));
  return s ? (JSON.parse(s) as StoredJob) : null;
}
export async function removeJob(id: string, opts: { keepCompanySet?: boolean } = {}): Promise<boolean> {
  if (isPostgresPrimary()) return deletePostgresJob(id);
  const j = await getStored(id);
  const p = redis.pipeline();
  if (j) {
    for (const key of zkeys(j)) p.zrem(key, id);
    removeExtras(p, j);
    p.hdel(k("dk"), j._i.dk);
    if (j._i.ck && !opts.keepCompanySet) p.srem(k("cos", j._i.ck), id);
  }
  p.del(k("job", id)).hdel(k("jh"), id);
  // Delete the mirror first: if PostgreSQL is unavailable, leave Redis intact so the worker can retry.
  await deletePostgresJob(id);
  await p.exec();
  return !!j;
}

/** After a COMPLETE crawl of one company board: anything it no longer lists has been closed, remove it now. */
export async function reconcileBoard(ck: string, seen: Set<string>): Promise<number> {
  if (isPostgresPrimary()) return reconcilePostgresBoard(ck, seen);
  const all = await redis.smembers(k("cos", ck));
  let closed = 0;
  for (const id of all) if (!seen.has(id)) { await removeJob(id); closed++; }
  return closed;
}
/** Safety net: remove jobs that no crawl has seen for EXPIRE_AFTER_DAYS (sources that vanished, closed pages...). */
export async function sweepExpired(): Promise<number> {
  const cutoff = Date.now() - config.expireAfterDays * 86_400_000;
  if (isPostgresPrimary()) return sweepPostgresExpired(cutoff);
  let n = 0;
  for (;;) {
    const ids = await redis.zrangebyscore(k("z", "lastseen"), "-inf", cutoff, "LIMIT", 0, 500);
    if (!ids.length) return n;
    for (const id of ids) { await removeJob(id); n++; }
  }
}

export async function jobCount(): Promise<number> { return isPostgresPrimary() ? countPostgresJobs() : redis.zcard(k("z", "all")); }
