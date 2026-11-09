try { process.loadEnvFile(".env"); } catch { /* no .env file */ }
const e = process.env;
const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(e.PORT, 3000),
  apiKey: e.API_KEY ?? "",                         // empty = open (development). Set it in production.
  corsOrigin: e.CORS_ORIGIN ?? "",
  publicBaseUrl: e.PUBLIC_BASE_URL ?? "https://nvoidai.com",
  seoPathTemplate: e.SEO_PATH_TEMPLATE ?? "/jobs/{country}/{city}/{title}",
  ratePerMinute: num(e.RATE_PER_MINUTE, 120),

  // ---- the answer: fast, partial-friendly, never an error because one source is down
  fastDeadlineMs: num(e.FAST_DEADLINE_MS, 4500),   // respond with what we have by then; slow sources keep going and warm the cache
  sourceTimeoutMs: num(e.SOURCE_TIMEOUT_MS, 9000),
  relatedDeadlineMs: num(e.RELATED_DEADLINE_MS, 3500),
  minResults: num(e.MIN_RESULTS, 12),              // fewer than this -> widen the search (related titles)
  maxResults: num(e.MAX_RESULTS_PER_QUERY, 300),
  cacheTtlMs: num(e.CACHE_TTL_MINUTES, 30) * 60_000,
  staleMaxMs: num(e.STALE_MAX_HOURS, 24) * 3_600_000,
  cacheMaxEntries: num(e.CACHE_MAX_ENTRIES, 500),  // memory only: nothing is written to disk
  sources: (e.SOURCES ?? "all").split(",").map((s) => s.trim()),
  feedCacheMs: num(e.FEED_CACHE_MINUTES, 15) * 60_000,
  webGapMs: num(e.WEB_GAP_MS, 800),
  hhUserAgent: e.HH_USER_AGENT ?? "NvoidJobsAPI/1.0 (jobs@nvoidai.com)",
  userAgent: e.USER_AGENT ?? "Mozilla/5.0 (compatible; NvoidBot/1.0; +https://nvoidai.com/bot)",

  // ---- optional company-board index, kept in RAM only (rebuilt from data/boards.json, a list of companies, not jobs)
  boardsFile: e.BOARDS_FILE ?? "data/boards.json",
  boardsRefreshMinutes: num(e.BOARDS_REFRESH_MINUTES, 60),
  maxDescriptionChars: num(e.MAX_DESCRIPTION_CHARS, 1200),
  dbPath: ":memory:",
  dataDir: e.DATA_DIR ?? "data",

  // ---- crawler/discovery (used only to build the company list and fill the RAM index)
  crawlConcurrency: num(e.CRAWL_CONCURRENCY, 8),
  hostDelayMs: num(e.HOST_DELAY_MS, 1000),
  apiDelayMs: num(e.API_DELAY_MS, 250),
  respectRobots: e.RESPECT_ROBOTS !== "false",
  closeAfterDays: 7, coldCrawlDays: 7, crawlIntervalHours: 12, maxPagesPerCompany: 150,
  indexIndiaOnly: false,
  companiesFile: e.COMPANIES_FILE ?? "seeds/companies.txt",
  domainsFile: e.DOMAINS_FILE ?? "seeds/domains.txt",
  domainScheme: e.DOMAIN_SCHEME ?? "https",
  ccBase: e.CC_BASE ?? "https://index.commoncrawl.org",
  ccMaxPages: num(e.CC_MAX_PAGES, 30),
  discoverCities: (e.DISCOVER_CITIES ?? "noida,delhi,gurgaon,dubai,riyadh,karachi,singapore,berlin,sydney,london").split(",").map((s) => s.trim()).filter(Boolean),
  discoverTitles: ["developer", "engineer"], discoverWebPages: 2, discoverEveryDays: 0, liveWebGapMs: num(e.WEB_GAP_MS, 800),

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

  // ---- public sources (all keyless). {q} {page} {area} {wo} are filled per request. Mutable so tests can point them at mocks.
  urls: {
    remotive: "https://remotive.com/api/remote-jobs?search={q}&limit=100",
    remoteok: "https://remoteok.com/api",
    wwr: "https://weworkremotely.com/remote-jobs.rss",
    workingnomads: "https://www.workingnomads.com/api/exposed_jobs/",
    himalayas: "https://himalayas.app/jobs/api/search?q={q}&page=1",
    jobicy: "https://jobicy.com/api/v2/remote-jobs?count=50&tag={q}",
    themuse: "https://www.themuse.com/api/public/jobs?page={page}",
    arbeitnow: "https://www.arbeitnow.com/api/job-board-api?page={page}",
    arbeitsagentur: "https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4/jobs?was={q}&page=1&size=50",
    mycareersfuture: "https://api.mycareersfuture.gov.sg/v2/jobs?search={q}&limit=50&page=0",
    hh: "https://api.hh.ru/vacancies?text={q}&area={area}&per_page=50&page=0",
    dou: "https://jobs.dou.ua/vacancies/feeds/?search={q}",
    ddg: "https://html.duckduckgo.com/html/",
  } as Record<string, string>,
};
export type AtsType = "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "recruitee" | "workable" | "bamboohr" | "breezy" | "workday";
