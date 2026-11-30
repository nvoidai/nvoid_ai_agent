import { getCountry, resolveCity, resolveCountry } from "./geo.js";
import { searchJobs, type SearchParams } from "./search.js";
import type { PublicJob } from "./types.js";

/** What the person is looking for. Everything is optional except that at least a title, a location or a country is needed. */
export interface Preferences {
  title?: string; location?: string; country?: string; type?: string;
  salary?: { min?: number; max?: number };   // annual, in the currency of the country
  noticeDays?: number;                        // the candidate's notice period in days (0 = can join immediately)
  since?: number;                             // ms: only jobs WE found after this moment
}
export interface Fit { score: number; reasons: string[]; title: "exact" | "related" | "none"; location: "exact" | "nearby" | "region" | "country" | "remote" | "any" | "none"; salary: "in-range" | "above" | "unknown" | "none"; notice: "accepted" | "unknown" | "none" }
export interface Recommended { job: PublicJob; fit: Fit }
export interface Recommendation { items: Recommended[]; candidates: number; truncated: boolean; excluded: { salaryBelowRange: number; noticeNotAccepted: number }; notes: string[] }

export const WINDOW_PAGES = 5; // 5 x 100: the newest 500 jobs that match the hard filters are ranked
const DAY = 86_400_000;

/** points the criteria can give; a criterion the person did not ask for does not count against a job */
const W = { title: 40, location: 25, salary: 15, notice: 10, fresh: 10 };

export async function recommend(p: Preferences): Promise<Recommendation> {
  const notes: string[] = [];
  const country = p.country ? resolveCountry(p.country) : undefined;
  const cc = country?.code ?? (p.location ? resolveCity(p.location).cc ?? resolveCountry(p.location)?.code : undefined);
  const cur = cc ? getCountry(cc)?.currency : undefined;
  const wantSalary = p.salary && (p.salary.min !== undefined || p.salary.max !== undefined) && cur ? p.salary : undefined;
  if (p.salary && !cur) notes.push("salary was ignored: amounts are in the currency of a country, so pass country (or a location inside one)");

  const base: SearchParams = { title: p.title, location: p.location, country: country?.code, type: p.type, addedAfter: p.since, explain: true, live: true, limit: 100 };
  const rows: { job: PublicJob; m: { title: "exact" | "related"; location: string } }[] = [];
  let total = 0;
  for (let page = 1; page <= WINDOW_PAGES; page++) {
    const r = await searchJobs({ ...base, page });
    total = r.total; r.jobs.forEach((job, i) => rows.push({ job, m: r.matches![i] }));
    if (!r.hasNext) break;
  }
  const now = Date.now(), excluded = { salaryBelowRange: 0, noticeNotAccepted: 0 };
  const asked = { title: !!p.title?.trim(), location: !!(p.location?.trim() || country), salary: !!wantSalary, notice: p.noticeDays !== undefined };
  const maxPoints = (asked.title ? W.title : 0) + (asked.location ? W.location : 0) + (asked.salary ? W.salary : 0) + (asked.notice ? W.notice : 0) + W.fresh;

  const items: Recommended[] = [];
  for (const { job, m } of rows) {
    let pts = 0; const reasons: string[] = [];
    const fit: Fit = { score: 0, reasons, title: "none", location: "none", salary: "none", notice: "none" };
    // title
    if (asked.title) { fit.title = m.title; pts += m.title === "exact" ? W.title : W.title * 0.5; reasons.push(m.title === "exact" ? "Matches your job title" : "Related to your job title"); }
    // location
    if (asked.location) {
      const t = m.location;
      fit.location = t === "exact" ? "exact" : t === "nearby" ? "nearby" : t === "remote" ? "remote" : t === "country" ? "country" : t === "all" ? "any" : "region";
      pts += t === "exact" ? W.location : t === "nearby" ? W.location * 0.7 : t === "remote" ? W.location * 0.4 : W.location * 0.5;
      const where = job.location.city ?? job.location.state ?? job.location.raw;
      reasons.push(t === "exact" ? `In ${where}` : t === "nearby" ? `Near ${p.location ?? where} (${where})` : t === "remote" ? "Remote" : `In ${job.location.state ?? getCountry(job.location.countryCode ?? "")?.name ?? where}`);
    }
    // salary: a job that pays less than the minimum is out; one that does not say is kept, ranked lower
    if (asked.salary) {
      const pay = job.salary && job.salary.currency === cur ? job.salary : null;
      if (!pay) { fit.salary = "unknown"; pts += W.salary * 0.4; }
      else if (wantSalary!.min !== undefined && pay.max < wantSalary!.min) { excluded.salaryBelowRange++; continue; }
      else if (wantSalary!.max !== undefined && pay.min > wantSalary!.max) { fit.salary = "above"; pts += W.salary; reasons.push(`Pays ${pay.label}, above your range`); }
      else { fit.salary = "in-range"; pts += W.salary; reasons.push(`Pays ${pay.label}`); }
    }
    // notice period: a job that says it cannot wait that long is out; one that does not say is kept, ranked lower
    if (asked.notice) {
      const max = job.noticePeriodDays;
      if (max === null || max === undefined) { fit.notice = "unknown"; pts += W.notice * 0.4; }
      else if (p.noticeDays! > max) { excluded.noticeNotAccepted++; continue; }
      else { fit.notice = "accepted"; pts += W.notice; reasons.push(max === 0 ? "Immediate joiners" : `Accepts a notice period of up to ${max} days`); }
    }
    // freshness: when we found it
    const ageDays = (now - Date.parse(job.firstSeen)) / DAY;
    pts += ageDays < 1 ? W.fresh : ageDays < 3 ? W.fresh * 0.8 : ageDays < 7 ? W.fresh * 0.6 : ageDays < 14 ? W.fresh * 0.4 : ageDays < 30 ? W.fresh * 0.2 : 0;
    if (ageDays < 3) reasons.push(ageDays < 1 ? "Found today" : "Found in the last 3 days");
    fit.score = Math.round((pts / maxPoints) * 100);
    items.push({ job, fit });
  }
  items.sort((a, b) => b.fit.score - a.fit.score || Date.parse(b.job.firstSeen) - Date.parse(a.job.firstSeen));
  const truncated = total > rows.length;
  if (truncated) notes.push(`${total} jobs match; the newest ${rows.length} were ranked`);
  return { items, candidates: rows.length, truncated, excluded, notes };
}
