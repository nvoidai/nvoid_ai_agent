import { config, type AtsType } from "../config.js";
import type { RawJob } from "../db.js";
import { getJson } from "./http.js";
import { stripHtml } from "./jsonld.js";

const url = (type: AtsType, token: string, offset = 0) =>
  config.atsUrls[type].replace(/\{token\}/g, token).replace("{offset}", String(offset));

export const ATS_TYPES: AtsType[] = ["greenhouse", "lever", "ashby", "smartrecruiters", "recruitee"];

export function detectAts(text: string): { type: AtsType; token: string } | undefined {
  let m = text.match(/boards-api\.greenhouse\.io\/v1\/boards\/([a-z0-9_-]+)/i) ?? text.match(/(?:job-)?boards\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/i);
  if (m && !["embed", "v1"].includes(m[1].toLowerCase())) return { type: "greenhouse", token: m[1] };
  m = text.match(/jobs\.lever\.co\/([a-z0-9_-]+)/i);
  if (m) return { type: "lever", token: m[1] };
  m = text.match(/jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/i);
  if (m) return { type: "ashby", token: m[1] };
  m = text.match(/(?:careers|jobs)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i);
  if (m) return { type: "smartrecruiters", token: m[1] };
  m = text.match(/\/\/([a-z0-9-]+)\.recruitee\.com/i);
  if (m && m[1] !== "www") return { type: "recruitee", token: m[1] };
  return undefined;
}

/** Fetch every open job of a company from its public job-board API. */
export async function fetchAts(type: AtsType, token: string, company: string): Promise<RawJob[]> {
  if (type === "greenhouse") {
    const d = await getJson(url(type, token));
    return (d.jobs ?? []).map((j: any): RawJob => ({
      title: j.title, company: j.company_name ?? company, location: j.location?.name, url: j.absolute_url, applyUrl: j.absolute_url,
      description: j.content ? stripHtml(stripHtml(String(j.content))).slice(0, 8000) : undefined, postedAt: j.updated_at,
    }));
  }
  if (type === "lever") {
    const d = await getJson(url(type, token));
    return (Array.isArray(d) ? d : []).map((j: any): RawJob => ({
      title: j.text, company, location: [j.categories?.location, ...(j.categories?.allLocations ?? [])].filter(Boolean).join(" | "),
      url: j.hostedUrl, applyUrl: j.applyUrl ?? j.hostedUrl, description: j.descriptionPlain, remote: j.workplaceType === "remote",
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : undefined,
      salary: j.salaryRange ? `${j.salaryRange.min}-${j.salaryRange.max} ${j.salaryRange.currency}` : undefined,
    }));
  }
  if (type === "ashby") {
    const d = await getJson(url(type, token));
    return (d.jobs ?? []).map((j: any): RawJob => ({
      title: j.title, company, location: [j.location, ...(j.secondaryLocations ?? []).map((s: any) => s.location)].filter(Boolean).join(" | "),
      url: j.jobUrl, applyUrl: j.applyUrl ?? j.jobUrl, description: j.descriptionPlain, remote: !!j.isRemote, postedAt: j.publishedAt,
    }));
  }
  if (type === "smartrecruiters") {
    const out: RawJob[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const d = await getJson(url(type, token, offset));
      const items: any[] = d.content ?? [];
      for (const j of items) {
        out.push({
          title: j.name, company: j.company?.name ?? company, remote: !!j.location?.remote,
          location: [j.location?.city, j.location?.region, j.location?.country?.toString().toUpperCase()].filter(Boolean).join(", "),
          url: `https://jobs.smartrecruiters.com/${token}/${j.id}`, postedAt: j.releasedDate,
        });
      }
      if (items.length < 100) break;
    }
    return out;
  }
  const d = await getJson(url("recruitee", token));
  return (d.offers ?? []).map((j: any): RawJob => ({
    title: j.title, company: j.company_name ?? company, location: j.location || [j.city, j.country].filter(Boolean).join(", "),
    url: j.careers_url, applyUrl: j.careers_apply_url ?? j.careers_url, description: j.description ? stripHtml(String(j.description)).slice(0, 8000) : undefined,
    remote: !!j.remote, postedAt: j.published_at,
  }));
}

/** Does this company slug exist on this job-board API? */
export async function probeAts(type: AtsType, token: string): Promise<boolean> {
  try {
    const d = await getJson(url(type, token));
    if (type === "lever") return Array.isArray(d);
    if (type === "greenhouse" || type === "ashby") return Array.isArray(d?.jobs);
    if (type === "smartrecruiters") return Array.isArray(d?.content) && (d.totalFound ?? 1) > 0;
    return Array.isArray(d?.offers);
  } catch { return false; }
}
