import { candidateJobs, poolSize, type Job } from "./db.js";
import { matchCity, type GeoLevel } from "./geo.js";
import { queryTerms, relevance } from "./titles.js";

export interface SearchParams {
  title: string; city?: string; page?: number; limit?: number; includeRemote?: boolean;
  minScore?: number; experienceYears?: number; source?: "nvoidai" | "public";
}
export interface SearchHit extends Job { score: number; relevance: number; geo: GeoLevel }

export function ftsQueryFor(title: string): string | null {
  const terms = queryTerms(title);
  if (!terms.length) return null;
  return terms.map((t) => "(" + t.options.map((o) => `"${o}"`).join(" OR ") + ")").join(" AND ");
}

const SENIOR = /\b(senior|sr|lead|principal|staff|architect|head|director|manager|vp)\b/i;
const JUNIOR = /\b(junior|jr|intern|internship|trainee|fresher|graduate)\b/i;

export interface Rateable { title: string; description: string; location: string; remote: boolean; source: string; postedAt: string; firstSeen?: string }
/** The one scoring rule used by stored search AND live search: title fit 60, city fit 30, freshness 10. */
export function rateJob(p: Pick<SearchParams, "title" | "city" | "includeRemote" | "experienceYears">, job: Rateable): { score: number; relevance: number; geo: GeoLevel } | null {
  const rel = relevance(p.title, job.title, job.description);
  if (rel < 0.45) return null;
  const geo = matchCity(job.location, job.remote, p.city, p.includeRemote ?? true);
  if (geo.level === "none") return null;
  const ageDays = (Date.now() - Date.parse(job.postedAt || job.firstSeen || "")) / 86_400_000;
  const recency = Number.isFinite(ageDays) ? Math.max(0, 1 - ageDays / 60) : 0.5;
  let score = 100 * (0.6 * rel + 0.3 * geo.score + 0.1 * recency);
  if (job.source === "nvoidai") score += 8;
  if (p.experienceYears !== undefined) {
    if (SENIOR.test(job.title) && p.experienceYears < 6) score -= 25;
    if (JUNIOR.test(job.title) && p.experienceYears >= 3) score -= 25;
    const yrs = `${job.title} ${job.description}`.match(/(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?(?:years|yrs)/i);
    if (yrs && Number(yrs[1]) > p.experienceYears + 1) score -= 20;
  }
  return { score: Math.max(0, Math.min(100, Math.round(score * 10) / 10)), relevance: Math.round(rel * 100) / 100, geo: geo.level };
}

export function searchJobs(p: SearchParams) {
  const page = Math.max(1, p.page ?? 1), limit = Math.min(100, Math.max(1, p.limit ?? 20));
  const q = ftsQueryFor(p.title);
  const pool = poolSize();
  const empty = { pool, total: 0, page, limit, jobs: [] as SearchHit[] };
  if (!q) return empty;

  const hits: SearchHit[] = [];
  for (const job of candidateJobs(q)) {
    if (p.source && job.source !== p.source) continue;
    const r = rateJob(p, job);
    if (!r || r.score < (p.minScore ?? 0)) continue;
    hits.push({ ...job, ...r });
  }
  hits.sort((a, b) => b.score - a.score || b.lastSeen.localeCompare(a.lastSeen));
  return { pool, total: hits.length, page, limit, jobs: hits.slice((page - 1) * limit, page * limit).map((h) => ({ ...h, description: h.description.slice(0, 400) })) };
}
