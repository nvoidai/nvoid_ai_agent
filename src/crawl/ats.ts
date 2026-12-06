import { config, type AtsType } from "../config.js";
import type { RawJob } from "../types.js";
import { getJson, postJson } from "./http.js";
import { stripHtml } from "./jsonld.js";

const url = (type: AtsType, token: string, offset = 0) =>
  config.atsUrls[type].replace(/\{token\}/g, token).replace("{offset}", String(offset));

export const ATS_TYPES: AtsType[] = ["greenhouse", "lever", "ashby", "workable", "smartrecruiters", "recruitee", "bamboohr", "breezy"];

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
  m = text.match(/apply\.workable\.com\/(?:api\/v\d\/widget\/accounts\/)?([a-z0-9_-]+)/i);
  if (m && !["api", "j"].includes(m[1].toLowerCase())) return { type: "workable", token: m[1] };
  m = text.match(/\/\/([a-z0-9-]+)\.bamboohr\.com/i);
  if (m && m[1] !== "www") return { type: "bamboohr", token: m[1] };
  m = text.match(/\/\/([a-z0-9-]+)\.breezy\.hr/i);
  if (m && m[1] !== "www") return { type: "breezy", token: m[1] };
  m = text.match(/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([A-Za-z0-9_-]+)/i);
  if (m && !["wday", "login"].includes(m[3].toLowerCase())) return { type: "workday", token: `${m[1]}|${m[2]}|${m[3]}` };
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
    for (let offset = 0; offset < config.maxJobsPerBoard; offset += 100) {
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
  if (type === "workday") {
    // Workday career sites (HCL, Genpact, Adobe, many large employers): token = tenant|wdN|site
    const [tenant, wd, site] = token.split("|");
    const host = `${tenant}.${wd}.myworkdayjobs.com`;
    const fill = (tpl: string, path = "") => tpl.replace("{host}", host).replace("{tenant}", tenant).replace("{site}", site).replace("{path}", path);
    const out: RawJob[] = [];
    let details = 0;
    const PAR = 4;                                     // pages fetched together: hides the network delay, the per-host throttle still spaces the requests
    const page = (offset: number, first: boolean) => postJson(fill(config.atsUrls.workday), { appliedFacets: {}, limit: 20, offset, searchText: "" }).catch((e) => { if (first) throw e; return { jobPostings: [] }; });
    let finished = false;
    for (let offset = 0; offset < config.maxJobsPerBoard && !finished; offset += 20 * PAR) {
      const offsets = Array.from({ length: PAR }, (_, i) => offset + i * 20).filter((o) => o < config.maxJobsPerBoard);
      const pages = await Promise.all(offsets.map((o) => page(o, o === 0)));
      const need: { j: any; at: number }[] = [];
      for (const d of pages) {
        const posts: any[] = d.jobPostings ?? [];
        for (const j of posts) {
          const location: string = j.locationsText ?? "";
          out.push({ title: j.title, company, location, url: `https://${host}/en-US/${site}${j.externalPath}`, description: (j.bulletFields ?? []).join(" ") || undefined, postedAt: j.postedOn });
          if (/^\d+\s+locations?$/i.test(location) && j.externalPath && details++ < 120) need.push({ j, at: out.length - 1 }); // "2 Locations": ask the job itself where
        }
        if (posts.length < 20) finished = true;
      }
      for (let i = 0; i < need.length; i += PAR) await Promise.all(need.slice(i, i + PAR).map(async ({ j, at }) => {
        try {
          const info = (await getJson(fill(config.atsUrls.workdayDetail, j.externalPath))).jobPostingInfo ?? {};
          out[at].location = [info.location, ...(info.additionalLocations ?? [])].filter(Boolean).join(" | ") || out[at].location;
          if (info.jobDescription) out[at].description = stripHtml(String(info.jobDescription)).slice(0, 8000);
        } catch { /* keep the short text */ }
      }));
    }
    return out;
  }
  if (type === "workable") {
    const d = await getJson(url(type, token));
    return (d.jobs ?? []).map((j: any): RawJob => ({
      title: j.title, company: d.name ?? company, location: [j.city, j.state, j.country].filter(Boolean).join(", "),
      url: j.url ?? `https://apply.workable.com/${token}/j/${j.shortcode}/`, applyUrl: j.application_url ?? j.url,
      description: j.description ? stripHtml(String(j.description)).slice(0, 8000) : undefined, remote: !!j.telecommuting, postedAt: j.published_on ?? j.created_at,
    }));
  }
  if (type === "bamboohr") {
    const d = await getJson(url(type, token));
    return (d.result ?? []).map((j: any): RawJob => ({
      title: j.jobOpeningName, company, location: [j.location?.city, j.location?.state].filter(Boolean).join(", "),
      url: `https://${token}.bamboohr.com/careers/${j.id}`, remote: j.isRemote === true || j.locationType === "1",
    }));
  }
  if (type === "breezy") {
    const d = await getJson(url(type, token));
    return (Array.isArray(d) ? d : []).map((j: any): RawJob => ({
      title: j.name, company: j.company?.name ?? company, location: j.location?.name ?? [j.location?.city, j.location?.country?.name].filter(Boolean).join(", "),
      url: j.url, remote: !!j.location?.is_remote, postedAt: j.published_date,
    }));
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
    if (type === "workable") return Array.isArray(d?.jobs);
    if (type === "bamboohr") return Array.isArray(d?.result);
    if (type === "breezy") return Array.isArray(d);
    return Array.isArray(d?.offers);
  } catch { return false; }
}
