/**
 * Shared set-up for the integration tests: a real PostgreSQL, one throw-away schema per test file (dropped at the end),
 * so nothing of your real data is ever touched.
 *   TEST_DATABASE_URL=postgresql://postgres:secret@127.0.0.1:5432/postgres npm test
 * Without TEST_DATABASE_URL the PostgreSQL tests are skipped.
 */
export function useTestDb(name: string) {
  const url = process.env.TEST_DATABASE_URL ?? process.env.NVOID_JOBS_TEST_DATABASE_URL;
  if (!url) { console.log(`SKIP ${name}: set TEST_DATABASE_URL to a PostgreSQL test database to run this test.`); process.exit(0); }
  Object.assign(process.env, { NVOID_JOBS_DATABASE_URL: url, NVOID_JOBS_PG_SCHEMA: `nvtest_${name}`, NVOID_JOBS_MIRROR_AGENT_JOBS: "false", STATS_CACHE_SECONDS: "0" });
}
