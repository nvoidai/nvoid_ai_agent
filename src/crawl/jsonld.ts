import * as cheerio from "cheerio";
import type { RawJob } from "../types.js";

export function stripHtml(html: string): string {
  return cheerio.load(`<div>${html}</div>`).text().replace(/\s+/g, " ").trim();
}
function flatten(x: any, out: any[] = []): any[] {
  if (Array.isArray(x)) x.forEach((i) => flatten(i, out));
  else if (x && typeof x === "object") { out.push(x); if (x["@graph"]) flatten(x["@graph"], out); }
  return out;
}
function place(loc: any): string {
  const arr = Array.isArray(loc) ? loc : loc ? [loc] : [];
  return arr.map((l) => {
    const a = l?.address ?? l;
    if (typeof a === "string") return a;
    return [a?.streetAddress, a?.addressLocality, a?.addressRegion, a?.addressCountry?.name ?? a?.addressCountry].filter((v) => typeof v === "string").join(", ");
  }).filter(Boolean).join(" | ");
}

/** schema.org JobPosting: the structured data most career pages publish for Google Jobs. */
export function parseJobPostings(html: string, pageUrl: string): RawJob[] {
  const $ = cheerio.load(html);
  const jobs: RawJob[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      for (const item of flatten(JSON.parse($(el).text()))) {
        const t = item["@type"];
        if (!(t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting")))) continue;
        const url = typeof item.url === "string" ? new URL(item.url, pageUrl).href : pageUrl;
        const sal = item.baseSalary?.value;
        jobs.push({
          title: String(item.title ?? "").trim(),
          company: item.hiringOrganization?.name,
          location: [place(item.jobLocation), place(item.applicantLocationRequirements)].filter(Boolean).join(" | ") || undefined,
          url,
          description: item.description ? stripHtml(String(item.description)).slice(0, 8000) : undefined,
          salary: sal ? `${sal.minValue ?? sal.value ?? ""}-${sal.maxValue ?? ""} ${item.baseSalary?.currency ?? ""}`.trim() : undefined,
          salaryMin: Number(sal?.minValue ?? sal?.value) || undefined, salaryMax: Number(sal?.maxValue ?? sal?.value) || undefined,
          currency: typeof item.baseSalary?.currency === "string" ? item.baseSalary.currency : undefined, salaryPeriod: typeof sal?.unitText === "string" ? sal.unitText : undefined,
          employmentType: Array.isArray(item.employmentType) ? item.employmentType.join(" ") : typeof item.employmentType === "string" ? item.employmentType : undefined,
          validThrough: typeof item.validThrough === "string" ? item.validThrough : undefined,
          postedAt: item.datePosted,
          remote: item.jobLocationType === "TELECOMMUTE",
        });
      }
    } catch { /* ignore broken JSON-LD */ }
  });
  return jobs.filter((j) => j.title);
}
