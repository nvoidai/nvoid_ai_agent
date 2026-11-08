import { config } from "../config.js";
import { jobIdFor, canonicalUrl, type RawJob } from "../db.js";
import { applyability } from "../apply/policy.js";
import { cityKeys } from "../geo.js";
import { rateJob, searchJobs } from "../search.js";
import { foldText } from "../titles.js";
import { SOURCES, sourceEnabled } from "./sources.js";

export interface LiveParams { title: string; city?: string; includeRemote?: boolean; experienceYears?: number; minScore?: number; pool?: boolean; sources?: string[] }
export interface LiveJob {
  id: string; title: string; company: string; location: string; url: string; source: string; score: number; relevance: number;
  geo: string; remote: boolean; salary: string; postedAt: string; description: string; applyable: "internal" | "public" | "none";
}
export type LiveEvent =
  | { type: "started"; sources: string[] }
  | { type: "jobs"; source: string; jobs: LiveJob[] }
  | { type: "source"; source: string; status: "ok" | "error" | "timeout"; count: number; ms: number; error?: string }
  | { type: "done"; total: number; ms: number };

class Deadline extends Error {}
function withDeadline<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Deadline("timeout")), ms);
    const onAbort = () => { clearTimeout(t); reject(new Error("aborted")); };
    signal.addEventListener("abort", onAbort, { once: true });
    p.then((v) => { clearTimeout(t); signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { clearTimeout(t); signal.removeEventListener("abort", onAbort); reject(e); });
  });
}

/**
 * Live federated search. Every source runs in parallel; each batch is emitted the moment that source answers.
 * Nothing is written to the database. A slow or broken source never delays or breaks the others.
 * Jobs are scored with the same title+city rules as stored search, de-duplicated across sources, and sent once.
 */
export async function liveSearch(p: LiveParams, emit: (e: LiveEvent) => void, signal: AbortSignal): Promise<void> {
  const t0 = Date.now();
  const active = SOURCES.filter((s) => sourceEnabled(s.id) && (!p.sources || p.sources.includes(s.id)));
  const out = (e: LiveEvent) => { if (!signal.aborted) emit(e); };
  out({ type: "started", sources: [...(p.pool ? ["companies"] : []), ...active.map((s) => s.id)] });

  const seenUrl = new Set<string>(), seenKey = new Set<string>();
  let total = 0;

  const accept = (source: string, raws: (RawJob & { _src?: string })[]): LiveJob[] => {
    const jobs: LiveJob[] = [];
    for (const r of raws) {
      if (!r?.url || !r?.title) continue;
      const url = canonicalUrl(r.url);
      const location = (r.location ?? "").slice(0, 200);
      const description = (r.description ?? "").slice(0, 3000);
      const rated = rateJob({ title: p.title, city: p.city, includeRemote: p.includeRemote, experienceYears: p.experienceYears }, {
        title: r.title, description, location, remote: !!r.remote, source: r._src ?? "public", postedAt: r.postedAt ?? "",
      });
      if (!rated || rated.score < (p.minScore ?? 0)) continue;
      const key = `${foldText(r.company ?? "")}|${foldText(r.title)}|${cityKeys(location)[0] ?? foldText(location).slice(0, 20)}`;
      if (seenUrl.has(url) || seenKey.has(key)) continue; // same job already shown from another source
      seenUrl.add(url); seenKey.add(key);
      jobs.push({
        id: jobIdFor(url), title: r.title.trim(), company: r.company ?? "", location, url, source, ...rated,
        remote: !!r.remote, salary: r.salary ?? "", postedAt: r.postedAt ?? "", description: description.slice(0, 400),
        applyable: applyability({ source: (r._src ?? "public") as any, url }),
      });
    }
    return jobs.sort((a, b) => b.score - a.score).slice(0, 100);
  };

  if (p.pool) { // optional: instant results from the companies pool, shown first
    const t = Date.now();
    const hits = searchJobs({ title: p.title, city: p.city, limit: 100, includeRemote: p.includeRemote, experienceYears: p.experienceYears, minScore: p.minScore });
    const jobs = accept("companies", hits.jobs.map((j) => ({ title: j.title, company: j.company, location: j.location, url: j.url, description: j.description, remote: j.remote, postedAt: j.postedAt, _src: j.source })));
    total += jobs.length;
    if (jobs.length) out({ type: "jobs", source: "companies", jobs });
    out({ type: "source", source: "companies", status: "ok", count: jobs.length, ms: Date.now() - t });
  }

  await Promise.all(active.map(async (s) => {
    const t = Date.now();
    try {
      const raws = await withDeadline(s.fetch({ q: p.title, city: p.city }), config.liveTimeoutMs, signal);
      const jobs = accept(s.id, raws);
      total += jobs.length;
      if (jobs.length) out({ type: "jobs", source: s.id, jobs });
      out({ type: "source", source: s.id, status: "ok", count: jobs.length, ms: Date.now() - t });
    } catch (e) {
      if (signal.aborted) return;
      const timeout = e instanceof Deadline;
      out({ type: "source", source: s.id, status: timeout ? "timeout" : "error", count: 0, ms: Date.now() - t, error: timeout ? undefined : String((e as Error).message).slice(0, 120) });
    }
  }));
  out({ type: "done", total, ms: Date.now() - t0 });
}
