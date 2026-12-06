import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { config } from "./config.js";

/**
 * PostgreSQL is the one and only store: jobs + search indexes, companies, the crawl queue, run history, counters, rate limits.
 * Everything lives in its own schema (NVOID_JOBS_PG_SCHEMA, default "nvoid_agent") so it never touches other apps' tables.
 */
if (!/^[a-z_][a-z0-9_]{0,40}$/i.test(config.pgSchema)) throw new Error(`NVOID_JOBS_PG_SCHEMA "${config.pgSchema}" is not a valid schema name`);
export const SCHEMA = config.pgSchema;

export let lastError = "";
export const pool = new Pool({
  connectionString: config.databaseUrl || undefined,
  max: Math.max(2, Math.min(50, config.pgPoolMax)),
  connectionTimeoutMillis: config.pgConnectionTimeoutMs,
  idleTimeoutMillis: 30_000,
  allowExitOnIdle: true,
  options: `-c search_path=${SCHEMA},public`,
});
pool.on("error", (e) => { lastError = e.message; console.error("postgres idle-client error:", e.message); });

export const query = <R extends QueryResultRow = any>(sql: string, params: unknown[] = []) => pool.query<R>(sql, params as any[]);

export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); const r = await fn(c); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
}

export async function ping(): Promise<number> { const s = Date.now(); await pool.query("SELECT 1"); return Date.now() - s; }
export async function closeDb(): Promise<void> { await pool.end(); }
export async function dropSchema(): Promise<void> { await pool.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`); }

const DDL = [
  `CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`,
  // one row per job: the public record (data), the full text, and every column the search filters on
  `CREATE TABLE IF NOT EXISTS jobs (
    id          text PRIMARY KEY,
    data        jsonb  NOT NULL,                 -- the stored job record (public fields + _i index refs)
    description text,                            -- full text for GET /agent/crawl/jobs/{id}
    hash        text   NOT NULL,                 -- content hash: unchanged jobs are only "touched"
    dk          text   NOT NULL,                 -- cross-source duplicate key (company|title|place)
    ck          text,                            -- company board this job came from (to close jobs a board no longer lists)
    co          text   NOT NULL DEFAULT '',      -- company slug
    src         text   NOT NULL,                 -- source id
    ts          bigint NOT NULL,                 -- posted time (ms): the sort order
    last_seen   bigint NOT NULL,                 -- last crawl that saw it (ms)
    added_at    bigint NOT NULL,                 -- when WE first found it (ms): "new since your last visit"
    tok         text[] NOT NULL DEFAULT '{}',    -- title words (synonym heads)
    loc         text[] NOT NULL DEFAULT '{}',    -- free location words
    city        text[] NOT NULL DEFAULT '{}',
    region      text[] NOT NULL DEFAULT '{}',    -- nearby-city regions
    ccs         text[] NOT NULL DEFAULT '{}',    -- country codes
    skill       text[] NOT NULL DEFAULT '{}',
    state       text   NOT NULL DEFAULT '',      -- "CC:slug"
    job_type    text   NOT NULL DEFAULT '',
    work_mode   text   NOT NULL DEFAULT '',
    level       text   NOT NULL DEFAULT '',
    remote      boolean NOT NULL DEFAULT false,
    in_remote   text[] NOT NULL DEFAULT '{}',    -- countries a remote job can be done from
    sal_cur     text   NOT NULL DEFAULT '',
    sal_min     bigint,
    sal_max     bigint
  )`,
  `CREATE INDEX IF NOT EXISTS jobs_ts_idx        ON jobs (ts DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS jobs_last_seen_idx ON jobs (last_seen)`,
  `CREATE INDEX IF NOT EXISTS jobs_dk_idx        ON jobs (dk)`,
  `CREATE INDEX IF NOT EXISTS jobs_ck_idx        ON jobs (ck) WHERE ck IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS jobs_co_idx        ON jobs (co text_pattern_ops)`,
  `CREATE INDEX IF NOT EXISTS jobs_src_idx       ON jobs (src)`,
  `CREATE INDEX IF NOT EXISTS jobs_added_idx     ON jobs (added_at)`,
  `CREATE INDEX IF NOT EXISTS jobs_state_idx     ON jobs (state) WHERE state <> ''`,
  `CREATE INDEX IF NOT EXISTS jobs_sal_idx       ON jobs (sal_cur, sal_max) WHERE sal_cur <> ''`,
  `CREATE INDEX IF NOT EXISTS jobs_tok_gin       ON jobs USING gin (tok)`,
  `CREATE INDEX IF NOT EXISTS jobs_loc_gin       ON jobs USING gin (loc)`,
  `CREATE INDEX IF NOT EXISTS jobs_city_gin      ON jobs USING gin (city)`,
  `CREATE INDEX IF NOT EXISTS jobs_region_gin    ON jobs USING gin (region)`,
  `CREATE INDEX IF NOT EXISTS jobs_ccs_gin       ON jobs USING gin (ccs)`,
  `CREATE INDEX IF NOT EXISTS jobs_skill_gin     ON jobs USING gin (skill)`,
  `CREATE INDEX IF NOT EXISTS jobs_in_remote_gin ON jobs USING gin (in_remote)`,
  // companies the crawler visits (key like "greenhouse:stripe" or "name:acme")
  `CREATE TABLE IF NOT EXISTS companies (key text PRIMARY KEY, data jsonb NOT NULL)`,
  // the crawl queue: a task is due when due_at <= now; claiming leases it by pushing due_at forward
  `CREATE TABLE IF NOT EXISTS sched (id text PRIMARY KEY, due_at bigint NOT NULL, fails int NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS sched_due_idx ON sched (due_at)`,
  `CREATE TABLE IF NOT EXISTS ondemand (hash text PRIMARY KEY, title text NOT NULL, location text, created_at bigint NOT NULL, done_until bigint NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS runs (id bigserial PRIMARY KEY, data jsonb NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value text NOT NULL, updated_at bigint NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS counters (name text PRIMARY KEY, n bigint NOT NULL DEFAULT 0)`,
  // optional public-shape copy of every job (NVOID_JOBS_MIRROR_AGENT_JOBS=true). Its own table: it must never be the main `jobs` table
  `CREATE TABLE IF NOT EXISTS "${config.mirrorTable}" (id text PRIMARY KEY, title text NOT NULL, company text, location jsonb NOT NULL, remote boolean NOT NULL DEFAULT false, work_mode text, job_type text, level text, experience jsonb, notice_period_days int, salary jsonb, skills jsonb NOT NULL DEFAULT '[]'::jsonb, summary text, posted_at timestamptz, first_seen timestamptz NOT NULL, valid_through timestamptz, source jsonb NOT NULL, url text NOT NULL, apply_url text)`,
  `CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit (id text NOT NULL, bucket bigint NOT NULL, n int NOT NULL DEFAULT 0, PRIMARY KEY (id, bucket))`,
];

/** Create everything that is missing. Safe to run on every start and from several processes at once (advisory lock). */
export async function ensureSchema(): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727274)");
    try { await c.query(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`); for (const sql of DDL.slice(1)) await c.query(sql); }
    finally { await c.query("SELECT pg_advisory_unlock(727274)"); }
  } finally { c.release(); }
}

// ---------- small key/value + counters (worker heartbeat, last successful crawl, quality counters)
export async function kvSet(key: string, value: string): Promise<void> {
  await query(`INSERT INTO kv (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`, [key, value, Date.now()]);
}
export async function kvGet(key: string): Promise<string | null> {
  const r = await query<{ value: string }>(`SELECT value FROM kv WHERE key = $1`, [key]); return r.rows[0]?.value ?? null;
}
export async function bumpCounters(inc: Record<string, number>): Promise<void> {
  const names = Object.keys(inc).filter((n) => inc[n]); if (!names.length) return;
  await query(`INSERT INTO counters (name, n) SELECT * FROM unnest($1::text[], $2::bigint[]) ON CONFLICT (name) DO UPDATE SET n = counters.n + EXCLUDED.n`, [names, names.map((n) => inc[n])]);
}
export async function getCounters(): Promise<Record<string, number>> {
  const r = await query<{ name: string; n: string }>(`SELECT name, n FROM counters`); return Object.fromEntries(r.rows.map((x) => [x.name, Number(x.n)]));
}
