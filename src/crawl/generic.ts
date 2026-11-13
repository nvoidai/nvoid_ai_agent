import * as cheerio from "cheerio";
import { config } from "../config.js";
import type { RawJob } from "../types.js";
import { detectAts } from "./ats.js";
import { getText } from "./http.js";
import { parseJobPostings } from "./jsonld.js";

const JOB_URL = /(job|career|opening|position|vacanc|requisition|posting|opportunit|apply)/i;
const SKIP_EXT = /\.(png|jpe?g|gif|svg|webp|pdf|zip|css|js|ico|mp4|woff2?)(\?|$)/i;

async function sitemapUrls(origin: string): Promise<string[]> {
  const found = new Set<string>();
  const queue: string[] = [];
  try {
    for (const m of (await getText(origin + "/robots.txt", { robots: false })).matchAll(/^sitemap:\s*(\S+)/gim)) queue.push(m[1]);
  } catch { /* none */ }
  if (!queue.length) queue.push(origin + "/sitemap.xml");
  let fetched = 0;
  while (queue.length && fetched < 6) {
    const sm = queue.shift()!;
    fetched++;
    try {
      const xml = await getText(sm, { robots: false });
      for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
        const loc = m[1];
        if (/\.xml(\.gz)?$/i.test(loc)) { if (/job|career|posting|position|vacanc/i.test(loc) || queue.length < 3) queue.push(loc); }
        else if (JOB_URL.test(new URL(loc).pathname) && !SKIP_EXT.test(loc)) found.add(loc);
      }
    } catch { /* sitemap missing */ }
  }
  return [...found];
}

/**
 * Any careers page: (1) is it really a hosted job board? use its API, (2) read schema.org JobPosting data,
 * (3) follow job-looking links and sitemap entries up to MAX_PAGES_PER_COMPANY.
 */
export async function crawlGeneric(careersUrl: string): Promise<{ jobs: RawJob[]; ats?: ReturnType<typeof detectAts> }> {
  const start = new URL(careersUrl);
  const html = await getText(careersUrl);
  const ats = detectAts(html) ?? detectAts(careersUrl);
  if (ats) return { jobs: [], ats };

  const jobs = new Map<string, RawJob>();
  const addFrom = (page: string, pageUrl: string) => { for (const j of parseJobPostings(page, pageUrl)) jobs.set(j.url, j); };
  addFrom(html, careersUrl);

  const seen = new Set<string>([careersUrl]);
  const queue: { url: string; depth: number }[] = [];
  const enqueue = (u: string, depth: number) => {
    try {
      const x = new URL(u); x.hash = "";
      const href = x.href;
      if (seen.has(href) || SKIP_EXT.test(href) || !/^https?:$/.test(x.protocol)) return;
      const sameSite = x.hostname === start.hostname || x.hostname.endsWith("." + start.hostname.replace(/^(www|careers|jobs)\./, ""));
      if (!sameSite) return;
      seen.add(href); queue.push({ url: href, depth });
    } catch { /* bad url */ }
  };
  const linksOf = (page: string, base: string, depth: number) => {
    const $ = cheerio.load(page);
    $("a[href]").each((_, a) => {
      const href = $(a).attr("href")!;
      if (/^(mailto:|tel:|javascript:|#)/.test(href)) return;
      try {
        const abs = new URL(href, base);
        if (JOB_URL.test(abs.pathname + abs.search) || abs.pathname.startsWith(start.pathname.replace(/\/$/, "") + "/")) enqueue(abs.href, depth);
      } catch { /* bad href */ }
    });
  };
  linksOf(html, careersUrl, 1);
  for (const u of await sitemapUrls(start.origin)) enqueue(u, 2);

  let fetched = 0;
  while (queue.length && fetched < config.maxPagesPerCompany) {
    const { url, depth } = queue.shift()!;
    fetched++;
    try {
      const page = await getText(url);
      const before = jobs.size;
      addFrom(page, url);
      if (depth < 2 && jobs.size === before) linksOf(page, url, depth + 1); // listing page: dig one level deeper
    } catch { /* skip page */ }
  }
  return { jobs: [...jobs.values()] };
}
