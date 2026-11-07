try { process.loadEnvFile(".env"); } catch { /* no .env file */ }
const e = process.env;

export const config = {
  port: Number(e.PORT ?? 3000),
  apiKey: e.API_KEY ?? "change-me",
  dbPath: e.DB_PATH ?? "data/nvoid.db",
  dataDir: e.DATA_DIR ?? "data",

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
export type AtsType = "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "recruitee";
