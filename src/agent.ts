import { config } from "./config.js";
import { addApplication, hasApplied } from "./db.js";
import { applierFor } from "./apply/applier.js";
import { applyability } from "./apply/policy.js";
import type { Profile } from "./profile.js";
import { searchJobs, type SearchHit } from "./search.js";

export interface RunReport { profileId: string; considered: number; applied: number; queued: number; failed: number; skippedNotApplyable: number; applications: any[] }

/**
 * Auto mode for one profile: search the own index by title+city, keep applyable public/internal jobs,
 * apply to the best matches, never twice, log everything. Login portals are never touched.
 */
export async function autoApply(profile: Profile, override?: { title: string; city?: string }): Promise<RunReport> {
  const report: RunReport = { profileId: profile.id, considered: 0, applied: 0, queued: 0, failed: 0, skippedNotApplyable: 0, applications: [] };
  const titles = override ? [override.title] : profile.titles;
  const cities: (string | undefined)[] = override ? [override.city] : profile.cities.length ? profile.cities : [undefined];

  const pool = new Map<string, SearchHit>();
  for (const title of titles) for (const city of cities) {
    const res = searchJobs({ title, city, limit: 100, minScore: config.minApplyScore, experienceYears: profile.experienceYears, includeRemote: profile.openToRemote });
    for (const j of res.jobs) if (!pool.has(j.id) || pool.get(j.id)!.score < j.score) pool.set(j.id, j);
  }
  const excluded = profile.excludeCompanies.map((c) => c.toLowerCase());
  const todo: SearchHit[] = [];
  for (const j of pool.values()) {
    report.considered++;
    if (applyability(j) === "none") { report.skippedNotApplyable++; continue; }
    if (!["exact", "nearby", "remote"].includes(j.geo)) continue;
    if (excluded.includes(j.company.toLowerCase()) || hasApplied(j.id, profile.id)) continue;
    todo.push(j);
  }
  todo.sort((a, b) => b.score - a.score);

  let n = 0;
  for (const j of todo.slice(0, config.maxApplicationsPerRun)) {
    if (n++ > 0 && config.applier !== "dry-run" && j.source !== "nvoidai") await new Promise((r) => setTimeout(r, config.applyDelaySeconds * 1000));
    const r = await applierFor(j as any).apply(profile, { ...j, description: "" } as any);
    addApplication({ jobId: j.id, profileId: profile.id, title: j.title, company: j.company, url: j.url, status: r.status, method: r.method, notes: r.notes, score: j.score });
    report.applications.push({ jobId: j.id, title: j.title, company: j.company, score: j.score, status: r.status, notes: r.notes });
    report[r.status === "applied" ? "applied" : r.status === "queued" ? "queued" : "failed"]++;
  }
  return report;
}
