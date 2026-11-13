import { config } from "../config.js";
import { addBoard } from "../registry.js";
import { detectAts } from "../crawl/ats.js";
import { ddgGate, ddgSearch } from "../sources/ddg.js";

const BOARD_HOSTS = ["boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com", "apply.workable.com", "jobs.smartrecruiters.com"];

/** Location-driven discovery: "which company boards have jobs in Noida?" Free web search, gated and polite. */
export async function discoverByLocation(opts: { cities?: string[]; titles?: string[]; pages?: number; log?: (s: string) => void } = {}) {
  const cities = opts.cities ?? config.discoverCities, titles = opts.titles ?? config.discoverTitles, pages = opts.pages ?? config.discoverWebPages;
  let added = 0, queries = 0, failed = 0;
  for (const city of cities) {
    let cityAdded = 0;
    for (const host of BOARD_HOSTS) for (const title of titles) for (let p = 0; p < pages; p++) {
      queries++;
      try {
        const hits = await ddgGate(() => ddgSearch(`site:${host} ${city} ${title}`, p * 30));
        for (const h of hits) { const ats = detectAts(h.url); if (ats && (await addBoard(ats.type, ats.token))) { added++; cityAdded++; } }
        if (!hits.length) break;
      } catch { failed++; break; }
    }
    opts.log?.(`  ${city}: +${cityAdded} new boards`);
  }
  return { added, queries, failed };
}
