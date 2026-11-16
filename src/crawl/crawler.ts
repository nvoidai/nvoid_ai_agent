import { config, type AtsType } from "../config.js";
import { k, redis } from "../redis.js";
import { markCrawled, upsertCompany, type Company } from "../registry.js";
import { reconcileBoard, upsertJobs } from "../store.js";
import { ATS_TYPES, detectAts, fetchAts, probeAts } from "./ats.js";
import { crawlGeneric } from "./generic.js";
import { slugs } from "./slugs.js";

export interface CrawlResult { company: string; found: number; added: number; closed: number; status: string; renamed?: boolean }

/** Which public job board (if any) does a company that was given by name only publish on? Probes likely slugs. */
async function probe(name: string) {
  for (const slug of slugs(name)) {
    const hits = await Promise.all(ATS_TYPES.map((t) => probeAts(t, slug))); // different hosts: all types at once, 8x faster than one by one
    const i = hits.findIndex(Boolean);
    if (i >= 0) return { type: ATS_TYPES[i], token: slug };
  }
  return undefined;
}

export async function crawlCompany(c: Company): Promise<CrawlResult> {
  const result = (r: Partial<CrawlResult>): CrawlResult => ({ company: c.name, found: 0, added: 0, closed: 0, status: "ok", ...r });
  let renamed = false;
  try {
    let ats = c.atsType && c.atsToken ? { type: c.atsType as AtsType, token: c.atsToken } : c.careersUrl ? detectAts(c.careersUrl) : undefined;
    if (!ats && !c.careersUrl) {
      const p = await probe(c.name);
      if (!p) { await markCrawled(c.key, "no public job board found: add its careers URL to seeds/companies.txt", 0); return result({ status: "no job board" }); }
      ats = { type: p.type as AtsType, token: p.token };
      const oldKey = c.key;
      c = await upsertCompany({ ...c, atsType: p.type, atsToken: p.token });
      if (c.key !== oldKey) { // the board now has its own record: drop the name-only one so it is never probed again
        await redis.hdel(k("co"), oldKey); await redis.zrem(k("sched"), `board|${oldKey}`);
        await redis.zadd(k("sched"), "NX", Date.now() + config.hotBoardHours * 3_600_000, `board|${c.key}`);
        renamed = true;
      }
    }
    let provider = "career-page", complete = false, raws;
    if (!ats && c.careersUrl) {
      const g = await crawlGeneric(c.careersUrl);
      if (g.ats) ats = g.ats; else { raws = g.jobs; complete = raws.length > 0; }
    }
    if (ats) { raws = await fetchAts(ats.type, ats.token, c.name); provider = ats.type; complete = true; if (!c.atsType) c = await upsertCompany({ ...c, atsType: ats.type, atsToken: ats.token }); }
    raws = (raws ?? []).slice(0, config.maxJobsPerBoard);
    const r = await upsertJobs(raws, { id: provider, name: provider === "career-page" ? "Company career page" : provider, type: "board" }, { company: c.name, ck: c.key });
    const closed = complete && r.ids.length ? await reconcileBoard(c.key, new Set(r.ids)) : 0;
    await markCrawled(c.key, "ok", r.ids.length);
    return result({ found: r.ids.length, added: r.added, closed, renamed });
  } catch (e) {
    const msg = (e as Error).message.slice(0, 200);
    await markCrawled(c.key, "error: " + msg, c.jobCount ?? 0);
    return result({ status: "error: " + msg });
  }
}
