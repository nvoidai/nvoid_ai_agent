import { config } from "./config.js";
import { crawlDue, type CrawlResult } from "./crawl/crawler.js";
import { listCompanies, poolSize } from "./db.js";
import { seedCompanies } from "./discover.js";
import { existsSync } from "node:fs";

/** companies.txt -> companies table -> crawl -> jobs stored in the database. Searches then run on that pool. */
export async function syncFromFile(opts: { file?: string; force?: boolean; log?: (r: CrawlResult) => void } = {}) {
  const file = opts.file ?? config.companiesFile;
  const seed = existsSync(file) ? await seedCompanies(file) : { added: [], missing: [], existing: 0 };
  const crawl = await crawlDue({ force: opts.force, log: opts.log });
  return {
    file, seed, crawled: crawl.length,
    newJobs: crawl.reduce((n, r) => n + r.added, 0),
    poolSize: poolSize(),
    needCareersUrl: listCompanies().filter((c) => !c.careers_url && !c.ats_type).map((c) => c.name),
    errors: crawl.filter((r) => r.status.startsWith("error")).map((r) => `${r.company}: ${r.status}`),
  };
}
