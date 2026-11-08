import { config, type AtsType } from "../config.js";
import { closeMissing, expireStale, listCompanies, markCrawled, nowIso, setAts, upsertJob, type CompanyRow, type RawJob } from "../db.js";
import { detectAts, fetchAts } from "./ats.js";
import { crawlGeneric } from "./generic.js";

export interface CrawlResult { company: string; found: number; added: number; closed: number; status: string }

export async function crawlCompany(c: CompanyRow): Promise<CrawlResult> {
  const started = nowIso();
  if (!c.careers_url && !(c.ats_type && c.ats_token)) {
    markCrawled(c.id, "needs careers url (not on a supported job board)", 0);
    return { company: c.name, found: 0, added: 0, closed: 0, status: "needs careers url" };
  }
  try {
    let ats = c.ats_type && c.ats_token ? { type: c.ats_type as AtsType, token: c.ats_token } : c.careers_url ? detectAts(c.careers_url) : undefined;
    let raws: RawJob[] = [];
    let provider = "career-page";
    let complete = false;

    if (!ats && c.careers_url) {
      const g = await crawlGeneric(c.careers_url);
      if (g.ats) ats = g.ats; else { raws = g.jobs; complete = raws.length > 0; }
    }
    if (ats) {
      raws = await fetchAts(ats.type, ats.token, c.name);
      provider = ats.type; complete = true;
      if (!c.ats_type) setAts(c.id, ats.type, ats.token);
    }

    let added = 0;
    for (const r of raws) {
      if (!r.url || !r.title) continue;
      if (upsertJob(r, { source: "public", provider, companyId: c.id, company: c.name }).isNew) added++;
    }
    const closed = complete ? closeMissing(c.id, started) : 0;
    markCrawled(c.id, "ok", raws.length);
    return { company: c.name, found: raws.length, added, closed, status: "ok" };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200);
    markCrawled(c.id, "error: " + msg, c.job_count);
    return { company: c.name, found: 0, added: 0, closed: 0, status: "error: " + msg };
  }
}

/** Crawl companies that are due (never crawled, or older than CRAWL_INTERVAL_HOURS). */
export async function crawlDue(opts: { force?: boolean; log?: (r: CrawlResult) => void } = {}): Promise<CrawlResult[]> {
  const cutoff = Date.now() - config.crawlIntervalHours * 3_600_000;
  const due = listCompanies().filter((c) => opts.force || !c.last_crawled || Date.parse(c.last_crawled) < cutoff);
  const results: CrawlResult[] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(config.crawlConcurrency, due.length) }, async () => {
      while (i < due.length) {
        const r = await crawlCompany(due[i++]);
        results.push(r);
        opts.log?.(r);
      }
    }),
  );
  expireStale();
  return results;
}
