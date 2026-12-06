import { COUNTRIES } from "./catalog/countries.js";
try { process.loadEnvFile(".env"); } catch { /* no .env file: real environment variables are used */ }
const e = process.env;
const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === "" ? d : !/^(false|0|no|off)$/i.test(v));

export const config = {
  env: e.NODE_ENV ?? "development",
  role: (e.ROLE ?? "all") as "api" | "worker" | "all",
  port: num(e.PORT, 3100),
  host: e.HOST ?? "0.0.0.0",
  // ---- security: send the key as  x-api-key: <key>  or  Authorization: Bearer <key>
  apiKeys: list(e.API_KEYS ?? e.API_KEY),            // read access (your apps)
  adminKeys: list(e.ADMIN_API_KEYS ?? e.ADMIN_API_KEY), // may trigger crawls (POST /agent/crawl/run)
  allowQueryKey: bool(e.ALLOW_QUERY_KEY, false),     // ?key=... leaks into logs; keep off
  corsOrigin: e.CORS_ORIGIN ?? "",
  trustProxy: e.TRUST_PROXY ?? "",
  ratePerMinute: num(e.RATE_PER_MINUTE, 600),
  publicBaseUrl: e.PUBLIC_BASE_URL ?? "https://nvoidai.com",
  // ---- PostgreSQL: the only data store (jobs, search indexes, companies, crawl queue, stats)
  databaseUrl: e.NVOID_JOBS_DATABASE_URL ?? e.DATABASE_URL ?? "",
  pgSchema: e.NVOID_JOBS_PG_SCHEMA ?? "nvoid_agent",            // every table of this service lives in this schema
  pgPoolMax: num(e.NVOID_JOBS_PG_POOL_MAX, 15),
  pgConnectionTimeoutMs: num(e.NVOID_JOBS_PG_CONNECTION_TIMEOUT_MS, 5000),
  mirrorAgentJobs: bool(e.NVOID_JOBS_MIRROR_AGENT_JOBS, false), // optional second copy of every job in the public shape, in its OWN table (below). Off by default: the `jobs` table is already the source of truth
  mirrorTable: e.NVOID_JOBS_MIRROR_TABLE ?? "agent_jobs",        // table name inside NVOID_JOBS_PG_SCHEMA; never \"jobs\" (that is the main table)
  statsCacheSeconds: num(e.STATS_CACHE_SECONDS, 15),            // GET /agent/stats scans the whole table: reuse the report for this long (0 = always live)
  targetPerCountry: num(e.TARGET_PER_COUNTRY, 300_000),   // the goal shown in /agent/stats (jobs per country); nothing is estimated against it
  queryCacheSeconds: num(e.QUERY_CACHE_SECONDS, 45),
  maxLimit: num(e.MAX_LIMIT, 100),
  // ---- index hygiene
  expireAfterDays: num(e.EXPIRE_AFTER_DAYS, 14),   // not seen by any crawl for this long = removed
  maxSummaryChars: 240,
  storeDescription: bool(e.STORE_DESCRIPTION, true),   // keep each job's full text (gzipped, ~1.5 KB) for GET /agent/crawl/jobs/{id}
  maxDescriptionChars: num(e.MAX_DESCRIPTION_CHARS, 8000),
  // ---- India focus + data quality
  focusCountries: list(e.FOCUS_COUNTRIES ?? COUNTRIES.map((c) => c.code).join(",")).map((c) => c.toUpperCase()),   // only jobs located in these countries (plus remote jobs that can be done from them) are stored. Default = the 26 catalogued countries. FOCUS_COUNTRIES=IN for India only; empty = everything, even unknown places
  maxAgeDays: num(e.MAX_AGE_DAYS, 45),             // a posting whose own date is older than this is not stored
  minQuality: num(e.MIN_QUALITY, 50),              // jobs scoring below this (0-100) are rejected: spam, pay-to-work, no company ...
  // ---- crawler
  workerConcurrency: num(e.WORKER_CONCURRENCY, 12),
  webConcurrency: num(e.WEB_CONCURRENCY, 1),          // web-search tasks (slow, one-at-a-time by nature) may use at most this many worker slots, so they never starve company boards
  slowTaskSeconds: num(e.SLOW_TASK_SECONDS, 60),      // a task slower than this is logged with its name
  hostDelayMs: num(e.HOST_DELAY_MS, 1000),
  apiDelayMs: num(e.API_DELAY_MS, 250),
  respectRobots: bool(e.RESPECT_ROBOTS, true),
  userAgent: e.USER_AGENT ?? "Mozilla/5.0 (compatible; NvoidBot/2.0; +https://nvoidai.com/bot)",
  requestTimeoutMs: num(e.REQUEST_TIMEOUT_MS, 20_000),
  hotBoardHours: num(e.BOARD_REFRESH_HOURS, 12),
  coldBoardDays: num(e.COLD_BOARD_DAYS, 7),
  feedRefreshHours: num(e.FEED_REFRESH_HOURS, 6),
  matrixRefreshDays: num(e.MATRIX_REFRESH_DAYS, 3),
  discoverEveryDays: num(e.DISCOVER_EVERY_DAYS, 7),
  maxJobsPerBoard: num(e.MAX_JOBS_PER_BOARD, 5000),
  maxPagesPerCompany: num(e.MAX_PAGES_PER_COMPANY, 150),
  maxPagesPerQuery: num(e.MAX_PAGES_PER_QUERY, 10),
  matrixEnabled: bool(e.MATRIX_ENABLED, true),
  matrixCitySkills: num(e.MATRIX_CITY_SKILLS, 60),   // top-N skills also crawled per popular city
  webSearch: bool(e.WEB_SEARCH, false),              // optional: dork public ATS pages by skill x city (fragile, rate-limited)
  webGapMs: num(e.WEB_GAP_MS, 1500),
  onDemandPerHour: num(e.ON_DEMAND_PER_HOUR, 60),
  companiesFile: e.COMPANIES_FILE ?? "seeds/companies.txt,seeds/india-companies.txt,seeds/us.txt,seeds/gb.txt,seeds/ca.txt,seeds/au.txt,seeds/de.txt,seeds/sg.txt,seeds/ae.txt,seeds/sa.txt,seeds/pk.txt",   // comma separated: every file is loaded
  domainsFile: e.DOMAINS_FILE ?? "seeds/domains.txt",
  domainScheme: e.DOMAIN_SCHEME ?? "https",
  ccBase: e.CC_BASE ?? "https://index.commoncrawl.org",
  ccMaxPages: num(e.CC_MAX_PAGES, 30),
  discoverCities: list(e.DISCOVER_CITIES ?? "bengaluru,pune,hyderabad,mumbai,delhi,new york,san francisco,austin,london,manchester,toronto,vancouver,sydney,melbourne,berlin,munich,singapore,dubai,abu dhabi,riyadh,jeddah,karachi,lahore"),
  discoverTitles: ["developer", "engineer"], discoverWebPages: 2,

  atsUrls: {
    greenhouse: "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true",
    lever: "https://api.lever.co/v0/postings/{token}?mode=json",
    ashby: "https://api.ashbyhq.com/posting-api/job-board/{token}",
    smartrecruiters: "https://api.smartrecruiters.com/v1/companies/{token}/postings?limit=100&offset={offset}",
    recruitee: "https://{token}.recruitee.com/api/offers/",
    workable: "https://apply.workable.com/api/v1/widget/accounts/{token}?details=true",
    bamboohr: "https://{token}.bamboohr.com/careers/list",
    breezy: "https://{token}.breezy.hr/json",
    workday: "https://{host}/wday/cxs/{tenant}/{site}/jobs",
    workdayDetail: "https://{host}/wday/cxs/{tenant}/{site}{path}",
  } as Record<string, string>,

  // public keyless sources. {q} {page} {offset} {area} {wo} filled per request. Mutable so tests can point them at a mock.
  urls: {
    remotive: "https://remotive.com/api/remote-jobs",
    remoteok: "https://remoteok.com/api",
    wwr: "https://weworkremotely.com/remote-jobs.rss",
    workingnomads: "https://www.workingnomads.com/api/exposed_jobs/",
    himalayasBulk: "https://himalayas.app/jobs/api?limit=20&offset={offset}",
    himalayas: "https://himalayas.app/jobs/api/search?q={q}&page={page}",
    jobicy: "https://jobicy.com/api/v2/remote-jobs?count=100&tag={q}",
    themuse: "https://www.themuse.com/api/public/jobs?page={page}",
    arbeitnow: "https://www.arbeitnow.com/api/job-board-api?page={page}",
    arbeitsagentur: "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was={q}&wo={wo}&page={page}&size=100",
    mycareersfuture: "https://api.mycareersfuture.gov.sg/v2/jobs?search={q}&limit=100&page={page0}",
    ddg: "https://html.duckduckgo.com/html/",
  } as Record<string, string>,
};
export type AtsType = "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "recruitee" | "workable" | "bamboohr" | "breezy" | "workday";

/** Fail closed: a production server without an API key would hand out all your data. */
export function assertConfig() {
  if (!/^[a-z_][a-z0-9_]{0,40}$/i.test(config.mirrorTable) || config.mirrorTable.toLowerCase() === "jobs") throw new Error(`NVOID_JOBS_MIRROR_TABLE "${config.mirrorTable}" is not allowed: use a plain name that is not "jobs" (the main table)`);
  if (!config.databaseUrl) throw new Error("NVOID_JOBS_DATABASE_URL must be set (postgresql://USER:PASSWORD@HOST:5432/DATABASE; URL-encode special characters in the password)");
  if (config.role !== "worker" && config.env === "production" && !config.apiKeys.length)
    throw new Error("API_KEY (or API_KEYS) must be set when NODE_ENV=production");
}
