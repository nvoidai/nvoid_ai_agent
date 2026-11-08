try { process.loadEnvFile(".env"); } catch { /* no .env file */ }
const e = process.env;

export const config = {
  port: Number(e.PORT ?? 3000),
  apiKey: e.API_KEY ?? "change-me",
  dbPath: e.DB_PATH ?? "data/nvoid.db",
  dataDir: e.DATA_DIR ?? "data",

  companiesFile: e.COMPANIES_FILE ?? "seeds/companies.txt",
  userAgent: e.USER_AGENT ?? "Mozilla/5.0 (compatible; NvoidBot/1.0; +https://nvoidai.com/bot)",
  crawlIntervalHours: Number(e.CRAWL_INTERVAL_HOURS ?? 12),
  crawlConcurrency: Number(e.CRAWL_CONCURRENCY ?? 4),
  hostDelayMs: Number(e.HOST_DELAY_MS ?? 1000),
  respectRobots: e.RESPECT_ROBOTS !== "false",
  closeAfterDays: Number(e.CLOSE_AFTER_DAYS ?? 7),
  maxPagesPerCompany: Number(e.MAX_PAGES_PER_COMPANY ?? 150),

  // public, keyless job-board endpoints that thousands of companies publish. {token} = company slug
  atsUrls: {
    greenhouse: "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true",
    lever: "https://api.lever.co/v0/postings/{token}?mode=json",
    ashby: "https://api.ashbyhq.com/posting-api/job-board/{token}",
    smartrecruiters: "https://api.smartrecruiters.com/v1/companies/{token}/postings?limit=100&offset={offset}",
    recruitee: "https://{token}.recruitee.com/api/offers/",
    workable: "https://apply.workable.com/api/v1/widget/accounts/{token}?details=true",
    bamboohr: "https://{token}.bamboohr.com/careers/list",
    breezy: "https://{token}.breezy.hr/json",
  } as Record<string, string>,

  // ---- live search (nothing is stored; results stream to the client as each source answers)
  liveTimeoutMs: Number(e.LIVE_TIMEOUT_MS ?? 12000),
  liveCacheMinutes: Number(e.LIVE_CACHE_MINUTES ?? 10),
  liveSources: (e.LIVE_SOURCES ?? "all").split(",").map((s) => s.trim()),
  liveWebGapMs: Number(e.LIVE_WEB_GAP_MS ?? 2000),
  liveTokenTtlSec: Number(e.LIVE_TOKEN_TTL_SEC ?? 300),
  liveSearchesPerMinute: Number(e.LIVE_SEARCHES_PER_MINUTE ?? 30),
  liveUrls: {
    remotive: "https://remotive.com/api/remote-jobs?search={q}&limit=100",
    arbeitnow: "https://www.arbeitnow.com/api/job-board-api?page={page}",
    remoteok: "https://remoteok.com/api",
    wwr: "https://weworkremotely.com/remote-jobs.rss",
    workingnomads: "https://www.workingnomads.com/api/exposed_jobs/",
    himalayasSearch: "https://himalayas.app/jobs/api/search?q={q}&page=1",
    himalayas: "https://himalayas.app/jobs/api?limit=20&offset={offset}",
    jobicy: "https://jobicy.com/api/v2/remote-jobs?count=50&tag={q}",
    themuse: "https://www.themuse.com/api/public/jobs?page={page}",
    hnHiringSearch: "https://hn.algolia.com/api/v1/search?query=%22Ask%20HN%3A%20Who%20is%20hiring%22&tags=story,author_whoishiring",
    hnComments: "https://hn.algolia.com/api/v1/search?tags=comment,story_{id}&query={q}&hitsPerPage=100",
    hnJobs: "https://hacker-news.firebaseio.com/v0/jobstories.json",
    hnItem: "https://hacker-news.firebaseio.com/v0/item/{id}.json",
    ddg: "https://html.duckduckgo.com/html/",
  } as Record<string, string>,

  applier: e.APPLIER ?? "playwright",
  headless: (e.HEADLESS ?? "true") === "true",
  applyDelaySeconds: Number(e.APPLY_DELAY_SECONDS ?? 30),
  minApplyScore: Number(e.MIN_APPLY_SCORE ?? 70),
  maxApplicationsPerRun: Number(e.MAX_APPLICATIONS_PER_RUN ?? 25),
  internalApplyUrl: e.INTERNAL_APPLY_URL ?? "",
  internalApplyToken: e.INTERNAL_APPLY_TOKEN ?? "",

  smtp: { host: e.SMTP_HOST ?? "", port: Number(e.SMTP_PORT ?? 587), user: e.SMTP_USER ?? "", pass: e.SMTP_PASS ?? "" },
  mailFrom: e.MAIL_FROM ?? "NvoidAI <jobs@nvoidai.com>",
  recoHour: Number(e.RECO_HOUR ?? 8),
  recoQuotas: JSON.parse(e.RECO_QUOTAS ?? '{"nvoidai":15,"public":15}') as Record<string, number>,
};
export type AtsType = "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "recruitee" | "workable" | "bamboohr" | "breezy";
