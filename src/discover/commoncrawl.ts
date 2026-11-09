import { config } from "../config.js";
import { addBoard, db } from "../db.js";
import { detectAts } from "../crawl/ats.js";
import { getJson, getText } from "../crawl/http.js";

// Hosts of public job boards. Common Crawl's free public index lists every page it has seen on them,
// so the company names (slugs) in those URLs give us thousands of real employers at once. No key, no account.
const PATTERNS = [
  "boards.greenhouse.io/*", "job-boards.greenhouse.io/*", "jobs.lever.co/*", "jobs.ashbyhq.com/*", "apply.workable.com/*",
  "jobs.smartrecruiters.com/*", "careers.smartrecruiters.com/*", "*.recruitee.com", "*.bamboohr.com", "*.breezy.hr", "*.myworkdayjobs.com",
];

export async function mineCommonCrawl(opts: { maxPages?: number; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const maxPages = opts.maxPages ?? config.ccMaxPages;
  const info = await getJson<any[]>(`${config.ccBase}/collinfo.json`);
  const api: string = info[0]?.["cdx-api"] ?? `${config.ccBase}/${info[0]?.id}-index`;
  log(`Common Crawl index: ${info[0]?.id}`);
  let added = 0, scanned = 0;

  for (const pattern of PATTERNS) {
    try {
      const q = `${api}?url=${encodeURIComponent(pattern)}&output=json`;
      const meta = JSON.parse(await getText(q + "&showNumPages=true", { robots: false, delayMs: 1500 }));
      const pages = Math.min(Number(meta.pages ?? 1), maxPages);
      let found = 0;
      for (let p = 0; p < pages; p++) {
        const body = await getText(`${q}&fl=url&filter=status:200&collapse=urlkey&page=${p}`, { robots: false, delayMs: 1500 });
        db().exec("BEGIN");
        for (const line of body.split("\n")) {
          if (!line.trim()) continue;
          scanned++;
          let url = "";
          try { url = JSON.parse(line).url; } catch { continue; }
          const ats = url ? detectAts(url) : undefined;
          if (ats && addBoard(ats.type, ats.token)) { added++; found++; }
        }
        db().exec("COMMIT");
      }
      log(`  ${pattern}: ${pages} page(s), +${found} new boards`);
    } catch (e) {
      try { db().exec("ROLLBACK"); } catch { /* no open transaction */ }
      log(`  ${pattern}: skipped (${(e as Error).message.slice(0, 80)})`);
    }
  }
  return { added, scanned };
}
