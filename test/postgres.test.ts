/**
 * Optional real PostgreSQL integration test.
 *
 * Run only against a dedicated test database that already has
 * monalisa.agent_jobs created. It inserts two temporary records, verifies their
 * JSONB fields, verifies an upsert, and deletes the temporary rows afterwards.
 *
 * Set NVOID_JOBS_TEST_DATABASE_URL; never point this at production data.
 */
import { randomBytes } from "node:crypto";

const testUrl = process.env.NVOID_JOBS_TEST_DATABASE_URL;
if (!testUrl) {
  console.log("SKIP PostgreSQL integration test: NVOID_JOBS_TEST_DATABASE_URL is not set.");
  process.exit(0);
}

process.env.NVOID_JOBS_DATABASE_URL = testUrl;

const { Pool } = await import("pg");
const { upsertPostgresJobs, closePostgres } = await import("../src/postgres.js");

const inspector = new Pool({ connectionString: testUrl, max: 2 });
const ids = [randomBytes(8).toString("hex"), randomBytes(8).toString("hex")];
const now = new Date().toISOString();

function sample(id: string, title: string) {
  return {
    id,
    title,
    company: "NvoidAI PostgreSQL Integration Test",
    location: {
      raw: "Noida, Uttar Pradesh, India",
      city: "Noida",
      state: "Uttar Pradesh",
      stateSlug: "uttar-pradesh",
      countryCode: "IN",
    },
    remote: false,
    skills: ["Java", "Spring Boot", "SQL"],
    summary: `${title} integration test record`,
    postedAt: now,
    employmentType: "full-time",
    salary: { min: 1_200_000, max: 1_800_000, currency: "INR", period: "year", label: "₹12–18 LPA" },
    noticePeriodDays: 30,
    workMode: "onsite",
    level: "mid",
    experience: { min: 3, max: 5 },
    quality: 95,
    validThrough: null,
    source: { id: "postgres-integration-test", name: "PostgreSQL Integration Test", type: "test" },
    url: `https://postgres-test.invalid/jobs/${id}`,
    applyUrl: `https://postgres-test.invalid/jobs/${id}/apply`,
    firstSeen: now,
    _i: {},
  };
}

let failed = false;
try {
  const jobs = [
    sample(ids[0], "PostgreSQL Test Job One"),
    sample(ids[1], "PostgreSQL Test Job Two"),
  ];

  const descriptions = new Map(ids.map(id => [id, "Full description text for " + id]));
  const firstWrite = await upsertPostgresJobs(jobs as any, descriptions);
  const firstCheck = await inspector.query(
    `SELECT id, title, location->>'country' AS country,
            salary->>'currency' AS currency,
            description, quality,
            skills @> '["Java"]'::jsonb AS has_java
       FROM monalisa.agent_jobs
      WHERE id = ANY($1::varchar[])
      ORDER BY id`,
    [ids],
  );

  if (firstWrite !== 2 || firstCheck.rowCount !== 2 ||
      firstCheck.rows.some((row) => row.country !== "IN" || row.currency !== "INR" || !row.has_java || !row.description?.startsWith("Full description text") || Number(row.quality) !== 95)) {
    throw new Error(`two-row insert / JSONB verification failed: wrote=${firstWrite}, rows=${firstCheck.rowCount}`);
  }
  console.log("PASS PostgreSQL: inserted two jobs and verified location, salary, skills JSONB, full description and quality.");

  jobs[0].summary = "Updated summary from the PostgreSQL upsert test.";
  const secondWrite = await upsertPostgresJobs([jobs[0]] as any);
  const updateCheck = await inspector.query(
    "SELECT summary FROM monalisa.agent_jobs WHERE id = $1",
    [ids[0]],
  );

  if (secondWrite !== 1 || updateCheck.rows[0]?.summary !== jobs[0].summary) {
    throw new Error("conflict update did not update the existing job row");
  }
  console.log("PASS PostgreSQL: upsert updated an existing job without creating a duplicate.");
} catch (error) {
  failed = true;
  console.error("FAIL PostgreSQL integration test:", (error as Error).message);
} finally {
  try {
    await inspector.query("DELETE FROM monalisa.agent_jobs WHERE id = ANY($1::varchar[])", [ids]);
  } catch (error) {
    failed = true;
    console.error("FAIL PostgreSQL integration cleanup:", (error as Error).message);
  }
  await inspector.end();
  await closePostgres();
}

if (failed) process.exitCode = 1;
