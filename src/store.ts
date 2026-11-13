import { config } from "./config.js";
import { buildJob } from "./indexing.js";
import { k, redis } from "./redis.js";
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
    ...i.region.map((r) => k("z", "region", r)), ...i.cc.map((c) => k("z", "cc", c)), ...i.skill.map((s) => k("z", "skill", s))];
};

export interface UpsertResult { added: number; updated: number; touched: number; duplicates: number; invalid: number; ids: string[] }
const BATCH = 400;

export async function upsertJobs(raws: RawJob[], source: SourceRef, ctx: { company?: string; ck?: string } = {}): Promise<UpsertResult> {
  const res: UpsertResult = { added: 0, updated: 0, touched: 0, duplicates: 0, invalid: 0, ids: [] };
  for (let off = 0; off < raws.length; off += BATCH) {
    const now = Date.now();
    const built: { job: StoredJob; hash: string }[] = [];
    const seen = new Set<string>();
    for (const r of raws.slice(off, off + BATCH)) {
      const b = buildJob(r, source, ctx, now);
      if (!b) { res.invalid++; continue; }
      if (seen.has(b.job.id)) continue; seen.add(b.job.id); built.push(b);
    }
    if (!built.length) continue;
    // phase 1: what do we already know?
    const p1 = redis.pipeline();
    for (const { job } of built) { p1.hget(k("jh"), job.id); p1.hget(k("dk"), job._i.dk); }
    const known = (await p1.exec())!.map((r) => r[1] as string | null);
    // phase 2: write
    const p2 = redis.pipeline();
    const replace: { job: StoredJob; hash: string }[] = [];
    built.forEach((b, i) => {
      const oldHash = known[i * 2], dkId = known[i * 2 + 1], { job } = b;
      res.ids.push(job.id);
      if (oldHash === b.hash) { p2.zadd(k("z", "lastseen"), now, job.id); if (job._i.ck) p2.sadd(k("cos", job._i.ck), job.id); res.touched++; return; }
      if (oldHash) { replace.push(b); return; }
      if (dkId && dkId !== job.id) { p2.zadd(k("z", "lastseen"), "XX", now, dkId); res.duplicates++; return; }
      p2.set(k("job", job.id), JSON.stringify(job)).hset(k("jh"), job.id, b.hash).hset(k("dk"), job._i.dk, job.id);
      for (const key of zkeys(job)) p2.zadd(key, key === k("z", "lastseen") ? now : job._i.ts, job.id);
      if (job._i.ck) p2.sadd(k("cos", job._i.ck), job.id);
      p2.sadd(k("meta", "sources"), job._i.src);
      for (const c of job._i.cc) p2.sadd(k("meta", "countries"), c);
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
      await p.exec(); res.updated++;
    }
  }
  return res;
}

export async function getStored(id: string): Promise<StoredJob | null> {
  const s = await redis.get(k("job", id));
  return s ? (JSON.parse(s) as StoredJob) : null;
}
export async function removeJob(id: string, opts: { keepCompanySet?: boolean } = {}): Promise<boolean> {
  const j = await getStored(id);
  const p = redis.pipeline();
  if (j) {
    for (const key of zkeys(j)) p.zrem(key, id);
    p.hdel(k("dk"), j._i.dk);
    if (j._i.ck && !opts.keepCompanySet) p.srem(k("cos", j._i.ck), id);
  }
  p.del(k("job", id)).hdel(k("jh"), id);
  await p.exec();
  return !!j;
}

/** After a COMPLETE crawl of one company board: anything it no longer lists has been closed, remove it now. */
export async function reconcileBoard(ck: string, seen: Set<string>): Promise<number> {
  const all = await redis.smembers(k("cos", ck));
  let closed = 0;
  for (const id of all) if (!seen.has(id)) { await removeJob(id); closed++; }
  return closed;
}
/** Safety net: remove jobs that no crawl has seen for EXPIRE_AFTER_DAYS (sources that vanished, closed pages...). */
export async function sweepExpired(): Promise<number> {
  const cutoff = Date.now() - config.expireAfterDays * 86_400_000;
  let n = 0;
  for (;;) {
    const ids = await redis.zrangebyscore(k("z", "lastseen"), "-inf", cutoff, "LIMIT", 0, 500);
    if (!ids.length) return n;
    for (const id of ids) { await removeJob(id); n++; }
  }
}

export async function jobCount(): Promise<number> { return redis.zcard(k("z", "all")); }
export async function indexStats() {
  const [total, sources, countries] = await Promise.all([redis.zcard(k("z", "all")), redis.smembers(k("meta", "sources")), redis.smembers(k("meta", "countries"))]);
  const p = redis.pipeline();
  sources.forEach((s) => p.zcard(k("z", "src", s))); countries.forEach((c) => p.zcard(k("z", "cc", c)));
  const r = (await p.exec())!.map((x) => Number(x[1]));
  const bySource = Object.fromEntries(sources.map((s, i) => [s, r[i]]).sort((a, b) => (b[1] as number) - (a[1] as number)));
  const byCountry = Object.fromEntries(countries.map((c, i) => [c, r[sources.length + i]]).sort((a, b) => (b[1] as number) - (a[1] as number)));
  const mem = /used_memory_human:(\S+)/.exec(await redis.info("memory"))?.[1];
  return { total, target: config.targetJobs, percentOfTarget: Math.round((total / config.targetJobs) * 1000) / 10, bySource, byCountry, redisMemory: mem };
}
