import { z } from "zod";
import type { Job } from "./db.js";
import { matchCity } from "./geo.js";
import { relevance } from "./titles.js";

export const CandidateSchema = z.object({
  id: z.string(), name: z.string(),
  currentTitle: z.string().optional(), city: z.string().optional(),
  skills: z.array(z.string()).default([]), experienceYears: z.number().default(0), summary: z.string().optional(),
  experience: z.array(z.object({ title: z.string(), company: z.string().optional(), years: z.number().optional() })).default([]),
});
export type Candidate = z.infer<typeof CandidateSchema>;

/** Recruiter side: rank applicants for a job from their full profile. Skills 40, role history 30, experience 15, location 15. */
export function rankCandidates(job: Pick<Job, "title" | "description" | "location" | "remote">, candidates: Candidate[]) {
  const text = `${job.title} ${job.description}`.toLowerCase();
  const minYears = Number(text.match(/(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?(?:years|yrs)/)?.[1] ?? NaN);

  return candidates.map((c) => {
    const reasons: string[] = [];
    const matched = c.skills.filter((s) => text.includes(s.toLowerCase()));
    const skill = Math.min(1, matched.length / 5);
    if (matched.length) reasons.push(`skills match: ${matched.slice(0, 6).join(", ")}`);

    const titles = [c.currentTitle, ...c.experience.map((e) => e.title)].filter((t): t is string => !!t);
    const roleScores = titles.map((t, i) => relevance(job.title, t) * (i === 0 ? 1 : 0.8));
    const role = Math.max(0, ...roleScores);
    if (role >= 0.6) reasons.push(`relevant role history (${titles[roleScores.indexOf(Math.max(...roleScores))]})`);

    let exp = 0.7;
    if (Number.isFinite(minYears)) {
      exp = c.experienceYears >= minYears ? (c.experienceYears > minYears + 8 ? 0.6 : 1) : Math.max(0, 1 - (minYears - c.experienceYears) / minYears);
      reasons.push(c.experienceYears >= minYears ? `${c.experienceYears} yrs meets ${minYears}+ yrs` : `${c.experienceYears} yrs, needs ${minYears}+`);
    }
    const geo = matchCity(job.location, job.remote, c.city);
    const loc = geo.level === "unknown" ? 0.5 : geo.score;
    if (geo.level === "exact" || geo.level === "nearby") reasons.push(`location: ${geo.level}`);

    const score = Math.round(40 * skill + 30 * role + 15 * exp + 15 * loc);
    return { candidateId: c.id, name: c.name, score, reasons };
  }).sort((a, b) => b.score - a.score);
}
