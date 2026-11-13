import { detectSkills, getSkill, resolveSkill } from "./catalog/skills.js";
import { TITLES } from "./catalog/index.js";
import { citiesIn } from "./geo.js";
import { head } from "./indexing.js";
import { searchJobs, type SearchParams } from "./search.js";
import { foldText, tokens } from "./titles.js";
import type { PublicJob } from "./types.js";

/**
 * Retrieval for an AI agent (the "R" in RAG): turn a career profile into the best-matching jobs, with a score and the reason for each,
 * plus a compact text block ready to paste into an LLM prompt. Deterministic and fast: no embedding model, no extra service.
 */
export interface MatchInput { text?: string; skills?: string[]; titles?: string[]; location?: string; country?: string; remote?: SearchParams["remote"]; limit?: number; context?: boolean }
export interface MatchedJob extends PublicJob { score: number; matchedSkills: string[]; missingSkills: string[]; why: string }
export interface MatchResult { profile: { skills: string[]; titles: string[]; location: string | null }; considered: number; jobs: MatchedJob[]; context?: string }

const TIER_W: Record<string, number> = { exact: 1, nearby: 0.7, any: 1, country: 0.6, remote: 0.5 };

export async function matchJobs(inp: MatchInput): Promise<MatchResult> {
  const text = (inp.text ?? "").slice(0, 20_000);
  const skills = [...new Set([...(inp.skills ?? []).map((s) => resolveSkill(s)).filter((s): s is string => !!s), ...detectSkills(text, 15)])].slice(0, 15);
  const ft = foldText(text);
  const titles = [...new Set([...(inp.titles ?? []).map((t) => t.trim()).filter(Boolean), ...TITLES.filter((t) => ft.includes(foldText(t.name))).slice(0, 3).map((t) => t.name)])].slice(0, 5);
  if (!skills.length && !titles.length) throw new Error("give skills, titles or a profile text that mentions some of the 370+ known skills");
  const location = inp.location?.trim() || (text && citiesIn(text.slice(0, 4000))[0]?.name) || undefined;
  const base: SearchParams = { location, country: inp.country, remote: inp.remote, limit: 100 };

  const pools = await Promise.all([
    ...skills.map((s) => searchJobs({ ...base, skills: [s] }).then((r) => ({ r, kind: "skill" as const }))),
    ...titles.map((t) => searchJobs({ ...base, title: t }).then((r) => ({ r, kind: "title" as const }))),
  ]);
  const cand = new Map<string, { job: PublicJob; tier: string; titleHit: number }>();
  for (const { r, kind } of pools) for (const job of r.jobs) {
    const tier = job.match?.location ?? "any", hit = kind === "title" ? (job.match?.title === "exact" ? 1 : 0.5) : 0;
    const prev = cand.get(job.id);
    if (!prev) cand.set(job.id, { job, tier, titleHit: hit });
    else { prev.titleHit = Math.max(prev.titleHit, hit); if ((TIER_W[tier] ?? 0) > (TIER_W[prev.tier] ?? 0)) prev.tier = tier; }
  }
  const want = new Set(skills), denom = Math.max(1, Math.min(skills.length, 8)), now = Date.now();
  const scored: MatchedJob[] = [];
  for (const { job, tier, titleHit } of cand.values()) {
    const matched = job.skills.filter((s) => want.has(s));
    if (!matched.length && !titleHit) continue;
    const ageDays = (now - Date.parse(job.postedAt ?? job.firstSeen)) / 86_400_000;
    const score = 0.45 * Math.min(1, matched.length / denom) + 0.25 * titleHit + 0.2 * (location ? TIER_W[tier] ?? 0.5 : 1) + 0.1 * Math.max(0, 1 - ageDays / 30);
    const names = (xs: string[]) => xs.map((s) => getSkill(s)?.name ?? s);
    const why = [matched.length ? `matches ${matched.length} of your skills (${names(matched).slice(0, 5).join(", ")})` : "", titleHit ? "title fits" : "", location ? (tier === "exact" ? `in ${location}` : tier === "nearby" ? `near ${location}` : tier === "remote" ? "remote" : "") : ""].filter(Boolean).join("; ");
    scored.push({ ...job, score: Math.round(score * 100), matchedSkills: matched, missingSkills: job.skills.filter((s) => !want.has(s)).slice(0, 6), why });
  }
  scored.sort((a, b) => b.score - a.score || Date.parse(b.postedAt ?? b.firstSeen) - Date.parse(a.postedAt ?? a.firstSeen));
  const jobs = scored.slice(0, Math.min(50, Math.max(1, inp.limit ?? 10)));
  const out: MatchResult = { profile: { skills: skills.map((s) => getSkill(s)?.name ?? s), titles, location: location ?? null }, considered: cand.size, jobs };
  if (inp.context) out.context = jobs.map((j, i) => `${i + 1}. ${j.title} at ${j.company ?? "unknown company"} (${j.location.raw || "location n/a"}${j.remote ? ", remote" : ""}) [fit ${j.score}%]\n   Skills: ${j.skills.map((s) => getSkill(s)?.name ?? s).join(", ") || "n/a"}\n   ${j.summary}\n   Apply: ${j.applyUrl}`).join("\n").slice(0, 8000);
  return out;
}
