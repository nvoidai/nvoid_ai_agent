import { Pool } from "pg";
import { config } from "./config.js";
import { getCountry } from "./geo.js";
import { k, redis } from "./redis.js";
import type { StoredJob } from "./types.js";

/**
 * Optional PostgreSQL mirror.
 *
 * Redis remains the live search/index store for the current release. PostgreSQL
 * receives the same normalized records in batches when NVOID_JOBS_DATABASE_URL is set.
 * With NVOID_JOBS_DATABASE_URL unset, every function here is a no-op except the explicit
 * backfill command, so existing deployments retain their current behavior.
 */
const pool = config.databaseUrl
  ? new Pool({
      connectionString: config.databaseUrl,
      max: Math.max(1, Math.min(20, config.pgPoolMax)),
      connectionTimeoutMillis: config.pgConnectionTimeoutMs,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
    })
  : null;

pool?.on("error", (error) => {
  console.error("postgres idle-client error:", error.message);
});

export const isPostgresEnabled = (): boolean => pool !== null;

type AgentJobRow = [
  string, string, string | null, string, boolean, string | null, string | null,
  string | null, string | null, number | null, string | null, string,
  string, string | null, string, string | null, string, string, string
];

const JSONB_POSITIONS = new Set([3, 8, 10, 11, 16]);
const COLUMNS = [
  "id", "title", "company", "location", "remote", "work_mode", "job_type",
  "level", "experience", "notice_period_days", "salary", "skills", "summary",
  "posted_at", "first_seen", "valid_through", "source", "url", "apply_url",
] as const;

function jsonValue(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/** Convert the internal crawler record to the exact public JSON shape used by agent_jobs.location. */
export function toAgentJobRow(job: StoredJob): AgentJobRow {
  const countryCode = job.location.countryCode;
  const location = {
    raw: job.location.raw,
    city: job.location.city,
    state: job.location.state,
    country: countryCode,
    countryName: countryCode ? getCountry(countryCode)?.name ?? null : null,
  };

  return [
    job.id,
    job.title,
    job.company,
    JSON.stringify(location),
    job.remote,
    job.workMode,
    job.employmentType,
    job.level,
    jsonValue(job.experience),
    job.noticePeriodDays ?? null,
    jsonValue(job.salary),
    JSON.stringify(job.skills ?? []),
    job.summary ?? "",
    job.postedAt,
    job.firstSeen,
    job.validThrough,
    JSON.stringify(job.source),
    job.url,
    job.applyUrl,
  ];
}

/**
 * Bulk insert/update the jobs already accepted by the existing Redis ingestion
 * pipeline. Each SQL statement is atomic; chunks avoid oversized SQL requests.
 */
export async function upsertPostgresJobs(jobs: StoredJob[]): Promise<number> {
  if (!pool || jobs.length === 0) return 0;

  const batchSize = 250;
  let written = 0;

  for (let offset = 0; offset < jobs.length; offset += batchSize) {
    const batch = jobs.slice(offset, offset + batchSize);
    const values: any[] = [];

    const rows = batch.map((job) => {
      const row = toAgentJobRow(job);
      const rowOffset = values.length;
      values.push(...row);

      const placeholders = row.map((_, index) => {
        const position = rowOffset + index;
        const marker = `$${position + 1}`;
        return JSONB_POSITIONS.has(index) ? `${marker}::jsonb` : marker;
      });
      return `(${placeholders.join(", ")})`;
    });

    const updates = COLUMNS
      .filter((column) => column !== "id" && column !== "first_seen")
      .map((column) => `${column} = EXCLUDED.${column}`);
    updates.push("first_seen = LEAST(existing.first_seen, EXCLUDED.first_seen)");

    const sql = `
      INSERT INTO monalisa.agent_jobs AS existing (${COLUMNS.join(", ")})
      VALUES ${rows.join(", ")}
      ON CONFLICT (id) DO UPDATE SET
        ${updates.join(", ")}
    `;

    const result = await pool.query(sql, values);
    written += result.rowCount ?? batch.length;
  }

  return written;
}

/**
 * One-time, restart-safe backfill of the current Redis job set into PostgreSQL.
 * It never deletes or modifies Redis keys. ZSCAN avoids offset pagination while
 * the crawler is still adding jobs; duplicate visits are safe because upserts
 * are idempotent.
 */
export async function backfillRedisJobs(batchSize = 500): Promise<{ scanned: number; written: number }> {
  if (!pool) {
    throw new Error("PostgreSQL is disabled. Configure NVOID_JOBS_DATABASE_URL before running db:backfill.");
  }

  let cursor = "0";
  let scanned = 0;
  let written = 0;

  do {
    const [nextCursor, members] = await redis.zscan(k("z", "all"), cursor, "COUNT", batchSize);
    cursor = nextCursor;

    const ids = members.filter((_value, index) => index % 2 === 0);
    if (ids.length === 0) continue;

    const records = await redis.mget(ids.map((id) => k("job", id)));
    const jobs: StoredJob[] = [];

    for (const record of records) {
      if (!record) continue;
      try {
        const job = JSON.parse(record) as StoredJob;
        if (job.id && job.title && job.location && job.source && job.url) jobs.push(job);
      } catch {
        // Ignore one malformed legacy Redis record and continue the backfill.
      }
    }

    if (jobs.length) written += await upsertPostgresJobs(jobs);
    scanned += ids.length;

    if (scanned > 0 && scanned % 10_000 < ids.length) {
      console.log(`PostgreSQL backfill: scanned ${scanned.toLocaleString()} Redis records; wrote ${written.toLocaleString()} rows`);
    }
  } while (cursor !== "0");

  return { scanned, written };
}

/** Keep the PostgreSQL mirror aligned when Redis expires or closes a job. */
export async function deletePostgresJob(id: string): Promise<boolean> {
  if (!pool) return false;
  const result = await pool.query("DELETE FROM monalisa.agent_jobs WHERE id = $1", [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function closePostgres(): Promise<void> {
  if (pool) await pool.end();
}
