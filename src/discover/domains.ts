import { readFile } from "node:fs/promises";
import * as cheerio from "cheerio";
import { config } from "../config.js";
import { addBoard, upsertCompany } from "../registry.js";
import { detectAts } from "../crawl/ats.js";
import { getText } from "../crawl/http.js";
import { parseJobPostings } from "../crawl/jsonld.js";

const PATHS = ["/careers", "/jobs", "/careers/", "/company/careers", "/about/careers", "/join-us"];

/** Given a company website, find its careers page and, if it is hosted on a public board, which one. */
export async function resolveCareers(domain: string) {
  const d = domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/^www\./, "");
  const s = config.domainScheme;
  const urls = d.includes(":")
    ? PATHS.map((p) => `${s}://${d}${p}`)
    : [`${s}://careers.${d}/`, `${s}://jobs.${d}/`, ...PATHS.map((p) => `${s}://${d}${p}`), ...PATHS.slice(0, 3).map((p) => `${s}://www.${d}${p}`)];
  for (const url of urls.slice(0, 11)) {
    let html: string;
    try { html = await getText(url); } catch { continue; }
    const ats = detectAts(html) ?? detectAts(url);
    if (ats) return { careersUrl: url, ats };
    if (parseJobPostings(html, url).length) return { careersUrl: url };
    const $ = cheerio.load(html);
    const jobLinks = $("a[href]").toArray().filter((a) => /(job|career|opening|position|vacanc|requisition)/i.test($(a).attr("href") ?? "")).length;
    if (/career|jobs|opening|join (us|our)/i.test($("title").text() + $("h1").first().text()) && jobLinks >= 2) return { careersUrl: url };
  }
  return null;
}

/** `domain.com`  |  `domain.com | Company Name`  |  `domain.com | Company Name | Noida,Delhi` */
export async function importDomains(file: string, log?: (s: string) => void) {
  const lines = (await readFile(file, "utf8")).split(/\r?\n/).map((l) => l.replace(/^\s*#.*$/, "").replace(/\s#\s.*$/, "").trim()).filter(Boolean);
  const resolved: string[] = [], failed: string[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < lines.length) {
      const [domain, name, cities] = lines[i++].split("|").map((s) => s.trim());
      const company = name || domain.replace(/\.(com|in|co|io|net|org)$/i, "").replace(/^\w/, (c) => c.toUpperCase());
      const locations = (cities ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      try {
        const r = await resolveCareers(domain);
        if (!r) { failed.push(domain); continue; }
        if (r.ats) { await addBoard(r.ats.type, r.ats.token); await upsertCompany({ name: company, atsType: r.ats.type, atsToken: r.ats.token, careersUrl: r.careersUrl, locations }); }
        else await upsertCompany({ name: company, careersUrl: r.careersUrl, locations });
        resolved.push(`${company} (${r.ats ? r.ats.type : "careers page"})`);
      } catch { failed.push(domain); }
    }
  }));
  log?.(`  domains: ${resolved.length} careers pages found, ${failed.length} not found`);
  return { resolved, failed };
}
