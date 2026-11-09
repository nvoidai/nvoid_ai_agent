import { config, type AtsType } from "../config.js";
import { closeMissing, expireStale, listCompanies, markCrawled, nowIso, setAts, upsertJob, type CompanyRow, type RawJob } from "../db.js";
import { detectAts, fetchAts } from "./ats.js";
import { servedLocation } from "../geo.js";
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

    let added = 0, kept = 0;
    for (const r of raws) {
      if (!r.url || !r.title) continue;
      if (!servedLocation(r.location, !!r.remote)) continue;
      kept++;
      if (upsertJob(r, { source: "public", provider, companyId: c.id, company: c.name }).isNew) added++;
    }
    const closed = complete ? closeMissing(c.id, started) : 0;
    markCrawled(c.id, "ok", kept);
    return { company: c.name, found: kept, added, closed, status: "ok" };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200);
    markCrawled(c.id, "error: " + msg, c.job_count);
    return { company: c.name, found: 0, added: 0, closed: 0, status: "error: " + msg };
  }
}

/** Hot boards (have relevant jobs) every CRAWL_INTERVAL_HOURS, cold boards (none) every COLD_CRAWL_DAYS. */
export function dueCompanies(force = false, now = Date.now()): CompanyRow[] {
  const hot = config.crawlIntervalHours * 3_600_000, cold = config.coldCrawlDays * 86_400_000;
  return listCompanies().filter((c) => {
    if (force || !c.last_crawled) return true;
    const age = now - Date.parse(c.last_crawled);
    return age > (c.job_count > 0 || c.last_status?.startsWith("error") ? hot : cold);
  });
}

/** Crawl the companies that are due. */
export async function crawlDue(opts: { force?: boolean; log?: (r: CrawlResult) => void } = {}): Promise<CrawlResult[]> {
  const due = dueCompanies(opts.force);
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
