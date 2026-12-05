import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { config } from "./config.js";
import { getCountry } from "./geo.js";
import { k, redis } from "./redis.js";
import type { IndexRefs, StoredJob } from "./types.js";

export interface PostgresJobInput {
  job: StoredJob;
  description?: string | null;
  hash?: string | null;
  lastSeenAt?: string | Date | null;
}
export interface CrawlWriteResult {
  written: number;
  added: number;
  updated: number;
  touched: number;
  duplicates: number;
  ids: string[];
}

const pool = config.databaseUrl
  ? new Pool({
      connectionString: config.databaseUrl,
      max: Math.max(1, Math.min(20, config.pgPoolMax)),
      connectionTimeoutMillis: config.pgConnectionTimeoutMs,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    })
  : null;

pool?.on("error", (error) => console.error("postgres idle-client error:", error.message));

export const isPostgresEnabled = (): boolean => pool !== null;
export const isPostgresPrimary = (): boolean => config.jobsStorageMode === "postgres";

export async function pgQuery<T extends QueryResultRow = any>(sql: string, values: unknown[] = []): Promise<QueryResult<T>> {
  if (!pool) throw new Error("PostgreSQL is disabled. Configure NVOID_JOBS_DATABASE_URL.");
  return pool.query<T>(sql, values);
}

const POSTGRES_SCHEMA_MIGRATIONS = [
  `CREATE SCHEMA IF NOT EXISTS monalisa`,
  `CREATE TABLE IF NOT EXISTS monalisa.agent_jobs (
    id VARCHAR(32) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    company VARCHAR(255),
    location JSONB NOT NULL,
    remote BOOLEAN NOT NULL DEFAULT FALSE,
    work_mode TEXT,
    job_type TEXT,
    level TEXT,
    experience JSONB,
    notice_period_days INTEGER,
    salary JSONB,
    skills JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary TEXT,
    posted_at TIMESTAMPTZ,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_through TIMESTAMPTZ,
    source JSONB,
    url TEXT,
    apply_url TEXT,
    description TEXT NOT NULL DEFAULT '',
    quality SMALLINT NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMPTZ,
    dedupe_key TEXT,
    content_hash TEXT,
    board_key TEXT,
    remote_countries JSONB NOT NULL DEFAULT '[]'::jsonb
  )`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS quality SMALLINT NOT NULL DEFAULT 0`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ`,
  `UPDATE monalisa.agent_jobs SET last_seen_at = COALESCE(first_seen, NOW()) WHERE last_seen_at IS NULL`,
  `ALTER TABLE monalisa.agent_jobs ALTER COLUMN last_seen_at SET DEFAULT NOW()`,
  `ALTER TABLE monalisa.agent_jobs ALTER COLUMN last_seen_at SET NOT NULL`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS dedupe_key TEXT`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS content_hash TEXT`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS board_key TEXT`,
  `ALTER TABLE monalisa.agent_jobs ADD COLUMN IF NOT EXISTS remote_countries JSONB NOT NULL DEFAULT '[]'::jsonb`,
  `DO $migration$
   BEGIN
     IF EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'monalisa' AND table_name = 'agent_jobs'
         AND column_name = 'job_type' AND data_type <> 'text'
     ) THEN
       ALTER TABLE monalisa.agent_jobs ALTER COLUMN job_type TYPE TEXT USING job_type::text;
     END IF;
     IF EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'monalisa' AND table_name = 'agent_jobs'
         AND column_name = 'level' AND data_type <> 'text'
     ) THEN
       ALTER TABLE monalisa.agent_jobs ALTER COLUMN level TYPE TEXT USING level::text;
     END IF;
   END
   $migrationimport { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { config } from "./config.js";
import { getCountry } from "./geo.js";
import { k, redis } from "./redis.js";
import type { IndexRefs, StoredJob } from "./types.js";

export interface PostgresJobInput {
  job: StoredJob;
  description?: string | null;
  hash?: string | null;
  lastSeenAt?: string | Date | null;
}
export interface CrawlWriteResult {
  written: number;
  added: number;
  updated: number;
  touched: number;
  duplicates: number;
  ids: string[];
}

const pool = config.databaseUrl
  ? new Pool({
      connectionString: config.databaseUrl,
      max: Math.max(1, Math.min(20, config.pgPoolMax)),
      connectionTimeoutMillis: config.pgConnectionTimeoutMs,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    })
  : null;

pool?.on("error", (error) => console.error("postgres idle-client error:", error.message));

export const isPostgresEnabled = (): boolean => pool !== null;
export const isPostgresPrimary = (): boolean => config.jobsStorageMode === "postgres";

export async function pgQuery<T extends QueryResultRow = any>(sql: string, values: unknown[] = []): Promise<QueryResult<T>> {
  if (!pool) throw new Error("PostgreSQL is disabled. Configure NVOID_JOBS_DATABASE_URL.");
  return pool.query<T>(sql, values);
}

,
] as const;

/**
 * Apply the idempotent schema migration automatically before startup, backfill,
 * verification or PostgreSQL-primary operation. A transaction-scoped advisory
 * lock prevents multiple PM2 processes from applying the same DDL concurrently.
 */
async function migratePostgresSchema(): Promise<void> {
  if (!pool) throw new Error("NVOID_JOBS_DATABASE_URL is required for PostgreSQL storage.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('nvoidai:career:monalisa.agent_jobs:schema-v1'))");
    for (const migration of POSTGRES_SCHEMA_MIGRATIONS) {
      await client.query(migration);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`PostgreSQL schema migration failed: ${message}`);
  } finally {
    client.release();
  }
}

export async function assertPostgresReady(): Promise<void> {
  if (!pool) throw new Error("NVOID_JOBS_DATABASE_URL is required for PostgreSQL storage mode.");
  const database = await pool.query("SELECT current_database() AS database");
  if (database.rows[0]?.database !== "career") {
    throw new Error(`PostgreSQL must connect to database career; current database is ${database.rows[0]?.database}`);
  }

  // No manual SQL step is required: bring a legacy agent_jobs table up to the
  // current schema before any API, crawler, backfill or verification query.
  await migratePostgresSchema();

  const required = [
    "id","title","company","location","remote","work_mode","job_type","level","experience",
    "notice_period_days","salary","skills","summary","posted_at","first_seen","valid_through",
    "source","url","apply_url","description","quality","last_seen_at","dedupe_key",
    "content_hash","board_key","remote_countries",
  ];
  const columns = await pool.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'monalisa' AND table_name = 'agent_jobs'
  `);
  const found = new Set(columns.rows.map((x: {column_name:string}) => x.column_name));
  const missing = required.filter((name) => !found.has(name));
  if (missing.length) throw new Error("PostgreSQL schema migration incomplete; missing columns: " + missing.join(", "));
}

const JSONB_POSITIONS = new Set([3, 8, 10, 11, 16, 25]);
const COLUMNS = [
  "id","title","company","location","remote","work_mode","job_type","level","experience",
  "notice_period_days","salary","skills","summary","posted_at","first_seen","valid_through",
  "source","url","apply_url","description","quality","last_seen_at","dedupe_key",
  "content_hash","board_key","remote_countries",
] as const;

function jsonValue(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") { try { return JSON.parse(value) as T; } catch { return fallback; } }
  return value as T;
}

/** Maps the database record back to the stored/API model. Internal Redis index fields are no longer required by API reads. */
export function fromPostgresRow(row: Record<string, any>): StoredJob {
  const location = parseJson<any>(row.location, {});
  const skills = parseJson<string[]>(row.skills, []);
  const source = parseJson<any>(row.source, { id: "unknown", name: "Unknown", type: "unknown" });
  const postedAt = iso(row.posted_at);
  const firstSeen = iso(row.first_seen) ?? new Date().toISOString();
  const countryCode = location.country ?? location.countryCode ?? null;
  const _i: IndexRefs = {
    tok: [], loc: [], city: [], region: [], cc: countryCode ? [countryCode] : [],
    skill: skills, co: "", src: source.id ?? "unknown",
    ts: Date.parse(postedAt ?? firstSeen), dk: row.dedupe_key ?? "",
    ck: row.board_key ?? undefined, st: "", jt: row.job_type ?? "",
    wm: row.work_mode ?? "", lv: row.level ?? "",
    sal: undefined, ir: parseJson<string[]>(row.remote_countries, []),
  };
  return {
    id: String(row.id), title: String(row.title), company: row.company ?? null,
    location: {
      raw: location.raw ?? "", city: location.city ?? null, state: location.state ?? null,
      stateSlug: location.stateSlug ?? null, countryCode,
    },
    remote: Boolean(row.remote), skills,
    summary: row.summary ?? "", postedAt, employmentType: row.job_type ?? null,
    salary: parseJson(row.salary, null), noticePeriodDays: row.notice_period_days ?? null,
    workMode: row.work_mode ?? null, level: row.level ?? null,
    experience: parseJson(row.experience, null), quality: Number(row.quality ?? 0),
    validThrough: iso(row.valid_through), source, url: row.url,
    applyUrl: row.apply_url ?? row.url, firstSeen, _i,
  };
}

function toRow(input: PostgresJobInput): unknown[] {
  const { job } = input;
  const cc = job.location.countryCode;
  const location = {
    raw: job.location.raw,
    city: job.location.city,
    state: job.location.state,
    country: cc,
    countryName: cc ? getCountry(cc)?.name ?? null : null,
  };
  return [
    job.id, job.title, job.company, JSON.stringify(location), job.remote,
    job.workMode, job.employmentType, job.level, jsonValue(job.experience),
    job.noticePeriodDays ?? null, jsonValue(job.salary), JSON.stringify(job.skills ?? []),
    job.summary ?? "", job.postedAt, job.firstSeen, job.validThrough,
    JSON.stringify(job.source), job.url, job.applyUrl,
    input.description ?? "", job.quality ?? null, input.lastSeenAt instanceof Date ? input.lastSeenAt.toISOString() : input.lastSeenAt ? new Date(input.lastSeenAt).toISOString() : new Date().toISOString(),
    job._i?.dk || null, input.hash ?? null, job._i?.ck ?? null,
    JSON.stringify(job._i?.ir ?? []),
  ];
}

async function writeInputs(inputs: PostgresJobInput[], enforceCrossSourceDedupe = true): Promise<CrawlWriteResult> {
  if (!pool || inputs.length === 0) return { written: 0, added: 0, updated: 0, touched: 0, duplicates: 0, ids: [] };
  const totals: CrawlWriteResult = { written: 0, added: 0, updated: 0, touched: 0, duplicates: 0, ids: [] };

  // Small bounded batches keep SQL statements below PostgreSQL's parameter limit.
  for (let offset = 0; offset < inputs.length; offset += 500) {
    const batch = inputs.slice(offset, offset + 500);
    const ids = batch.map(x => x.job.id);
    const dedupeKeys = [...new Set(batch.map(x => x.job._i?.dk).filter((x): x is string => !!x))];
    const existing = await pool.query(
      `SELECT id, dedupe_key, content_hash FROM monalisa.agent_jobs
       WHERE id = ANY($1::varchar[]) OR dedupe_key = ANY($2::varchar[])`,
      [ids, dedupeKeys],
    );
    const byId = new Map<string, any>();
    const byDedupe = new Map<string, any>();
    for (const row of existing.rows) {
      byId.set(row.id, row);
      if (row.dedupe_key && !byDedupe.has(row.dedupe_key)) byDedupe.set(row.dedupe_key, row);
    }

    const accepted: PostgresJobInput[] = [];
    const seenDedupe = new Set<string>();
    const duplicateIds = new Set<string>();
    for (const input of batch) {
      const id = input.job.id;
      const dk = input.job._i?.dk || "";
      const current = byId.get(id);
      const duplicate = dk ? byDedupe.get(dk) : undefined;
      if (enforceCrossSourceDedupe && dk && seenDedupe.has(dk)) { totals.duplicates++; continue; }
      if (enforceCrossSourceDedupe && duplicate && duplicate.id !== id) {
        duplicateIds.add(duplicate.id);
        totals.duplicates++;
        if (enforceCrossSourceDedupe && dk) seenDedupe.add(dk);
        continue;
      }
      if (dk) seenDedupe.add(dk);
      accepted.push(input);
      totals.ids.push(id);
      if (!current) totals.added++;
      else if (input.hash && current.content_hash === input.hash) totals.touched++;
      else totals.updated++;
    }
    if (duplicateIds.size) {
      await pool.query(
        "UPDATE monalisa.agent_jobs SET last_seen_at = NOW() WHERE id = ANY($1::varchar[])",
        [[...duplicateIds]],
      );
    }
    for (let start = 0; start < accepted.length; start += 250) {
      const rows = accepted.slice(start, start + 250);
      const values: unknown[] = [];
      const tuples = rows.map(input => {
        const row = toRow(input);
        const begin = values.length;
        values.push(...row);
        return `(${row.map((_, index) => {
          const position = begin + index;
          const marker = `$${position + 1}`;
          return JSONB_POSITIONS.has(index) ? `${marker}::jsonb` : marker;
        }).join(", ")})`;
      });
      const updates = COLUMNS
        .filter(column => column !== "id" && column !== "first_seen")
        .map(column => {
          if (column === "description") return "description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE existing.description END";
          if (column === "content_hash") return "content_hash = COALESCE(EXCLUDED.content_hash, existing.content_hash)";
          if (column === "last_seen_at") return "last_seen_at = GREATEST(existing.last_seen_at, EXCLUDED.last_seen_at)";
          return `${column} = EXCLUDED.${column}`;
        });
      updates.push("first_seen = LEAST(existing.first_seen, EXCLUDED.first_seen)");
      const result = await pool.query(`
        INSERT INTO monalisa.agent_jobs AS existing (${COLUMNS.join(", ")})
        VALUES ${tuples.join(", ")}
        ON CONFLICT (id) DO UPDATE SET ${updates.join(", ")}
      `, values);
      totals.written += result.rowCount ?? rows.length;
    }
  }
  return totals;
}

/** Bulk writer used by Redis mirroring, historical backfill and the PostgreSQL-primary crawler. */
export async function upsertPostgresJobs(jobs: StoredJob[], descriptions = new Map<string, string>(), hashes = new Map<string, string>()): Promise<number> {
  const result = await writeInputs(jobs.map(job => ({
    job, description: descriptions.get(job.id) ?? "", hash: hashes.get(job.id) ?? null,
  })));
  return result.written;
}
export async function upsertPostgresCrawlJobs(inputs: PostgresJobInput[]): Promise<CrawlWriteResult> {
  return writeInputs(inputs);
}

export async function getPostgresStoredJob(id: string): Promise<StoredJob | null> {
  if (!pool) return null;
  const r = await pool.query("SELECT * FROM monalisa.agent_jobs WHERE id = $1 LIMIT 1", [id]);
  return r.rows[0] ? fromPostgresRow(r.rows[0]) : null;
}
export async function getPostgresDescription(id: string): Promise<string | null> {
  if (!pool) return null;
  const r = await pool.query("SELECT description FROM monalisa.agent_jobs WHERE id = $1 LIMIT 1", [id]);
  return r.rows[0]?.description || null;
}
export async function clearRedisJobIdentity(ids: string[]): Promise<void> {
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const p = redis.pipeline();
    for (const id of batch) {
      p.unlink(k("job", id), k("jd", id));
      p.zrem(k("z", "all"), id);
      p.zrem(k("z", "lastseen"), id);
    }
    await p.exec();
  }
}

/** Delete one PostgreSQL job; in primary mode also remove its legacy Redis identity so migration verification stays consistent. */
export async function deletePostgresJob(id: string): Promise<boolean> {
  if (!pool) return false;
  if (isPostgresPrimary()) await clearRedisJobIdentity([id]);
  const result = await pool.query("DELETE FROM monalisa.agent_jobs WHERE id = $1 RETURNING id", [id]);
  return (result.rowCount ?? 0) > 0;
}
export async function reconcilePostgresBoard(ck: string, seen: Set<string>): Promise<number> {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  const ids = [...seen];
  const stale = ids.length
    ? await pool.query("SELECT id FROM monalisa.agent_jobs WHERE board_key = $1 AND NOT (id = ANY($2::varchar[]))", [ck, ids])
    : await pool.query("SELECT id FROM monalisa.agent_jobs WHERE board_key = $1", [ck]);
  const deletedIds = stale.rows.map(row => String(row.id));
  if (deletedIds.length) await clearRedisJobIdentity(deletedIds);
  const result = ids.length
    ? await pool.query("DELETE FROM monalisa.agent_jobs WHERE board_key = $1 AND NOT (id = ANY($2::varchar[]))", [ck, ids])
    : await pool.query("DELETE FROM monalisa.agent_jobs WHERE board_key = $1", [ck]);
  return result.rowCount ?? 0;
}
export async function sweepPostgresExpired(cutoff: number): Promise<number> {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  const stale = await pool.query("SELECT id FROM monalisa.agent_jobs WHERE last_seen_at < $1", [new Date(cutoff)]);
  const deletedIds = stale.rows.map(row => String(row.id));
  if (deletedIds.length) await clearRedisJobIdentity(deletedIds);
  const result = await pool.query("DELETE FROM monalisa.agent_jobs WHERE last_seen_at < $1", [new Date(cutoff)]);
  return result.rowCount ?? 0;
}

export async function countPostgresJobs(): Promise<number> {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  const r = await pool.query("SELECT COUNT(*)::bigint AS total FROM monalisa.agent_jobs");
  return Number(r.rows[0].total);
}
export async function getPostgresUnresolved(limit = 40_000) {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  return pool.query(`
    SELECT id,title,company,location,remote,job_type,work_mode,level,experience,
           notice_period_days,salary,skills,summary,posted_at,first_seen,valid_through,
           source,url,apply_url,description,quality,last_seen_at,dedupe_key,content_hash,
           board_key,remote_countries
    FROM monalisa.agent_jobs
    WHERE COALESCE(location->>'country','') = ''
    ORDER BY first_seen DESC LIMIT $1
  `, [limit]);
}
export async function getPostgresStats() {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  const [totals, countries, sources] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::bigint AS jobs,
        COUNT(*) FILTER (WHERE COALESCE(posted_at, first_seen) >= NOW() - INTERVAL '1 day')::bigint AS d1,
        COUNT(*) FILTER (WHERE COALESCE(posted_at, first_seen) >= NOW() - INTERVAL '7 days')::bigint AS d7,
        COUNT(*) FILTER (WHERE COALESCE(posted_at, first_seen) >= NOW() - INTERVAL '30 days')::bigint AS d30
      FROM monalisa.agent_jobs
    `),
    pool.query(`
      SELECT location->>'country' AS code, COUNT(*)::bigint AS jobs,
        COUNT(*) FILTER (WHERE COALESCE(posted_at, first_seen) >= NOW() - INTERVAL '1 day')::bigint AS d1,
        COUNT(DISTINCT NULLIF(location->>'state',''))::bigint AS states,
        COUNT(DISTINCT NULLIF(location->>'city',''))::bigint AS cities,
        COUNT(*) FILTER (WHERE salary IS NOT NULL)::bigint AS with_salary
      FROM monalisa.agent_jobs
      GROUP BY location->>'country'
    `),
    pool.query(`
      SELECT COALESCE(source->>'id','unknown') AS id, COUNT(*)::bigint AS jobs
      FROM monalisa.agent_jobs GROUP BY source->>'id'
    `),
  ]);
  return { totals: totals.rows[0], countries: countries.rows, sources: sources.rows };
}

export async function backfillRedisJobs(batchSize = 500): Promise<{
  scanned: number; loaded: number; written: number; missingRecords: number; missingDescriptions: number;
}> {
  if (!pool) throw new Error("PostgreSQL is disabled. Configure NVOID_JOBS_DATABASE_URL before running db:backfill.");
  await assertPostgresReady();
  let cursor = "0", scanned = 0, loaded = 0, written = 0, missingRecords = 0, missingDescriptions = 0;
  const jobPrefix = k("job", "");
  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", k("job", "*"), "COUNT", batchSize);
    cursor = nextCursor;
    if (!keys.length) continue;
    const ids = keys.map(key => key.startsWith(jobPrefix) ? key.slice(jobPrefix.length) : "").filter(Boolean);
    const records = await redis.mget(keys);
    const hashes = ids.length ? await redis.hmget(k("jh"), ...ids) : [];
    const lastSeenScores = ids.length ? await redis.call("ZMSCORE", k("z", "lastseen"), ...ids) as (string | null)[] : [];
    const descriptions = await Promise.all(ids.map(async id => {
      const buffer = await redis.getBuffer(k("jd", id));
      if (!buffer) return "";
      try { return gunzipSync(buffer).toString("utf8"); } catch { return ""; }
    }));
    const inputs: PostgresJobInput[] = [];
    for (let i = 0; i < ids.length; i++) {
      const record = records[i];
      if (!record) { missingRecords++; continue; }
      try {
        const job = JSON.parse(record) as StoredJob;
        if (!job.id || !job.title || !job.location || !job.source || !job.url) { missingRecords++; continue; }
        if (!descriptions[i]) missingDescriptions++;
        const score = Number(lastSeenScores[i]);
        const lastSeenAt = Number.isFinite(score) && score > 0 ? new Date(score).toISOString() : job.firstSeen;
        inputs.push({ job, description: descriptions[i], hash: hashes[i] ?? null, lastSeenAt });
      } catch { missingRecords++; }
    }
    if (inputs.length) {
      const result = await writeInputs(inputs, false);
      written += result.written;
      loaded += inputs.length;
    }
    scanned += ids.length;
    if (scanned > 0 && scanned % 10_000 < ids.length) {
      console.log(`PostgreSQL backfill: scanned ${scanned.toLocaleString()} Redis job keys; loaded ${loaded.toLocaleString()}; wrote ${written.toLocaleString()}; missing records ${missingRecords.toLocaleString()}; missing descriptions ${missingDescriptions.toLocaleString()}`);
    }
  } while (cursor !== "0");
  return { scanned, loaded, written, missingRecords, missingDescriptions };
}

export async function verifyRedisPostgres(batchSize = 1000) {
  if (!pool) throw new Error("PostgreSQL is disabled.");
  await assertPostgresReady();
  const indexed = await redis.zcard(k("z", "all"));
  const jobPrefix = k("job", "");
  const descriptionPrefix = k("jd", "");
  let jobCursor = "0", descriptionCursor = "0", indexCursor = "0";
  let redisJobKeys = 0, redisDescriptionKeys = 0, redisIndexIdsScanned = 0;
  let missingRecords = 0, missingRows = 0, missingDescriptions = 0;

  // Verify every persisted job:* record, not just members currently present in z:all.
  do {
    const [next, keys] = await redis.scan(jobCursor, "MATCH", k("job", "*"), "COUNT", batchSize);
    jobCursor = next;
    if (!keys.length) continue;
    const ids = keys.map(key => key.startsWith(jobPrefix) ? key.slice(jobPrefix.length) : "").filter(Boolean);
    const records = await redis.mget(keys);
    const found = await pool.query("SELECT id FROM monalisa.agent_jobs WHERE id = ANY($1::varchar[])", [ids]);
    const dbIds = new Set(found.rows.map(row => row.id));
    for (let i = 0; i < ids.length; i++) {
      let validRecord = false;
      try {
        const record = records[i];
        const job = record === null ? null : JSON.parse(record) as StoredJob;
        validRecord = !!job && job.id === ids[i] && !!job.title && !!job.location && !!job.source && !!job.url;
      } catch { validRecord = false; }
      if (!validRecord) missingRecords++;
      if (!dbIds.has(ids[i])) missingRows++;
    }
    redisJobKeys += ids.length;
  } while (jobCursor !== "0");

  // Verify all persisted full-description blobs independently, including any legacy orphaned jd:* keys.
  do {
    const [next, keys] = await redis.scan(descriptionCursor, "MATCH", k("jd", "*"), "COUNT", batchSize);
    descriptionCursor = next;
    if (!keys.length) continue;
    const ids = keys.map(key => key.startsWith(descriptionPrefix) ? key.slice(descriptionPrefix.length) : "").filter(Boolean);
    const redisDescriptions = await Promise.all(ids.map(async id => {
      const buffer = await redis.getBuffer(k("jd", id));
      if (!buffer) return null;
      try { return gunzipSync(buffer).toString("utf8"); } catch { return null; }
    }));
    const found = await pool.query(
      "SELECT id, md5(description) AS description_hash FROM monalisa.agent_jobs WHERE id = ANY($1::varchar[])",
      [ids],
    );
    const byId = new Map<string, string>();
    for (const row of found.rows) byId.set(String(row.id), String(row.description_hash));
    for (let i = 0; i < ids.length; i++) {
      const description = redisDescriptions[i];
      const expectedHash = description === null ? undefined : createHash("md5").update(description).digest("hex");
      const databaseHash = byId.get(ids[i]);
      if (databaseHash === undefined || databaseHash !== expectedHash) missingDescriptions++;
    }
    redisDescriptionKeys += ids.length;
  } while (descriptionCursor !== "0");

  // Also verify every id in the legacy API/search index, even if its job:* key was already lost.
  do {
    const [next, members] = await redis.zscan(k("z", "all"), indexCursor, "COUNT", batchSize);
    indexCursor = next;
    const ids = members.filter((_value, index) => index % 2 === 0);
    if (!ids.length) continue;
    const found = await pool.query("SELECT id FROM monalisa.agent_jobs WHERE id = ANY($1::varchar[])", [ids]);
    const dbIds = new Set(found.rows.map(row => row.id));
    for (const id of ids) if (!dbIds.has(id)) missingRows++;
    redisIndexIdsScanned += ids.length;
  } while (indexCursor !== "0");

  const [total, descCount, countries] = await Promise.all([
    pool.query("SELECT COUNT(*)::bigint AS total FROM monalisa.agent_jobs"),
    pool.query("SELECT COUNT(*)::bigint AS total FROM monalisa.agent_jobs WHERE COALESCE(description,'') <> ''"),
    pool.query("SELECT location->>'country' AS country, COUNT(*)::bigint AS jobs FROM monalisa.agent_jobs GROUP BY 1 ORDER BY 2 DESC"),
  ]);
  return {
    redisIndexed: indexed, redisIndexIdsScanned, redisJobKeys, redisDescriptionKeys,
    redisMissingRecords: missingRecords, redisIdsMissingInPostgres: missingRows,
    redisDescriptionsMissingInPostgres: missingDescriptions,
    postgresRows: Number(total.rows[0].total), postgresRowsWithDescription: Number(descCount.rows[0].total),
    byCountry: countries.rows,
    safeToCutover: missingRecords === 0 && missingRows === 0 && missingDescriptions === 0,
  };
}

async function unlinkPattern(pattern: string): Promise<number> {
  let cursor = "0", removed = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 1000);
    cursor = next;
    if (keys.length) { await redis.unlink(...keys); removed += keys.length; }
  } while (cursor !== "0");
  return removed;
}

/** Remove only job records and job search indexes. Queue, scheduler, rate limits, runs and company registry remain. */
export async function purgeRedisJobData(): Promise<Record<string, number>> {
  if (!pool || !isPostgresPrimary()) throw new Error("Refusing Redis job purge: set NVOID_JOBS_STORAGE_MODE=postgres and restart after a verified backfill.");
  const verification = await verifyRedisPostgres();
  if (!verification.safeToCutover) throw new Error("Refusing Redis job purge: run db:backfill again and resolve missing Redis/PostgreSQL records or descriptions first.");
  const prefix = config.prefix;
  const removed: Record<string, number> = {};
  for (const group of ["job", "jd", "z", "qc"]) removed[group] = await unlinkPattern(`${prefix}:${group}:*`);
  removed.cos = await unlinkPattern(`${prefix}:cos:*`);
  removed.meta = await unlinkPattern(`${prefix}:meta:states:*`) + await unlinkPattern(`${prefix}:meta:cities:*`);
  for (const key of ["jh", "dk", "meta:sources", "meta:countries"]) {
    const full = k(key);
    if (await redis.exists(full)) { await redis.unlink(full); removed[key] = 1; } else removed[key] = 0;
  }
  return removed;
}

export async function closePostgres(): Promise<void> {
  if (pool) await pool.end();
}
