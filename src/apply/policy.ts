import type { Job } from "../db.js";

// Login-walled portals: a bot cannot (and must not) apply there. Indexed jobs never come from them, but guard anyway.
const LOGIN_PORTALS = /(^|\.)(linkedin|naukri|indeed|glassdoor|apna|foundit|monster|shine|timesjobs|instahyre|ziprecruiter)\./i;

export type Applyability = "internal" | "public" | "none";
export function applyability(job: Pick<Job, "source" | "url">): Applyability {
  if (job.source === "nvoidai") return "internal";
  try { return LOGIN_PORTALS.test(new URL(job.url).hostname + ".") ? "none" : "public"; } catch { return "none"; }
}
