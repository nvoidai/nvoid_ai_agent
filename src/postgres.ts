import { config } from "./config.js";
import { pool, SCHEMA } from "./db.js";
import { getCountry } from "./geo.js";
import type { StoredJob } from "./types.js";

/**
 * Optional public-shape copy of every job, in its own table (NVOID_JOBS_MIRROR_TABLE, default agent_jobs, inside the service schema).
 * The primary store is this service's own schema (see db.ts); this table is written best-effort AFTER the primary write
 * has committed, so a missing or locked mirror table never stops crawling. Off by default; turn it on with NVOID_JOBS_MIRROR_AGENT_JOBS=true.
 */
export const isMirrorEnabled = (): boolean => !!config.databaseUrl && config.mirrorAgentJobs;

const mirrorName = () => `"${SCHEMA}"."${config.mirrorTable}"`;
let lastWarn = 0;
const warn = (what: string, e: unknown) => { if (Date.now() - lastWarn > 60_000) { lastWarn = Date.now(); console.error(`agent_jobs mirror ${what} failed (crawling continues):`, (e as Error).message); } };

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
 * Bulk insert/update jobs already accepted by the ingestion pipeline. Each SQL statement is atomic; chunks avoid oversized SQL requests.
 */
export async function upsertPostgresJobs(jobs: StoredJob[]): Promise<number> {
  if (!isMirrorEnabled() || jobs.length === 0) return 0;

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
      INSERT INTO ${mirrorName()} AS existing (${COLUMNS.join(", ")})
      VALUES ${rows.join(", ")}
      ON CONFLICT (id) DO UPDATE SET
        ${updates.join(", ")}
    `;

    const result = await pool.query(sql, values);
    written += result.rowCount ?? batch.length;
  }

  return written;
}

/** Best-effort wrappers used by the store: they never throw. */
export async function mirrorUpsert(jobs: StoredJob[]): Promise<void> { try { await upsertPostgresJobs(jobs); } catch (e) { warn("write", e); } }
export async function mirrorDelete(ids: string[]): Promise<void> {
  if (!isMirrorEnabled() || !ids.length) return;
  try { await pool.query(`DELETE FROM ${mirrorName()} WHERE id = ANY($1::text[])`, [ids]); } catch (e) { warn("delete", e); }
}
