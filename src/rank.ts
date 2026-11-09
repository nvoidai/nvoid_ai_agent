import { matchPlace, type GeoLevel, type WantedPlace } from "./geo.js";
import { relevance } from "./titles.js";

export interface Rated { score: number; relevance: number; geo: GeoLevel }
/** Title fit 60, place fit 30, freshness 10. Jobs that do not fit the title or are in another country are dropped. */
export function rate(p: { title: string; want: WantedPlace; includeRemote: boolean },
  job: { title: string; description?: string; location?: string; remote: boolean; postedAt?: string }): Rated | null {
  const rel = relevance(p.title, job.title, job.description ?? "");
  if (rel < 0.45) return null;
  const geo = matchPlace(job, p.want, p.includeRemote);
  if (geo.level === "none") return null;
  const age = (Date.now() - Date.parse(job.postedAt ?? "")) / 86_400_000;
  const recency = Number.isFinite(age) ? Math.max(0, 1 - age / 60) : 0.5;
  return { score: Math.round(100 * (0.6 * rel + 0.3 * geo.score + 0.1 * recency) * 10) / 10, relevance: rel, geo: geo.level };
}
