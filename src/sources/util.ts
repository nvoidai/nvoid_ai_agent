import * as cheerio from "cheerio";
import { config } from "../config.js";
import { stripHtml } from "../crawl/jsonld.js";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const arr = (x: any): any[] => (Array.isArray(x) ? x : []);
export const txt = (h: unknown) => stripHtml(String(h ?? "")).slice(0, 1500);
export const iso = (x: unknown) => (typeof x === "number" ? new Date(x < 1e12 ? x * 1000 : x).toISOString() : x ? String(x) : undefined);
export const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(String(v[k] ?? "")));
/** A "remote" job restricted to one country (USA only, Germany only) must not show up for everyone. */
export const openRemote = (loc?: string) => !loc || /worldwide|anywhere|global|international|remote|apac|asia|emea|work from home|\bwfh\b|flexible/i.test(loc);

export async function http(url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, {
    ...init,
    headers: { "user-agent": config.userAgent, accept: "application/json,application/rss+xml,text/xml,text/html,*/*", ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(config.sourceTimeoutMs * 2), // the source deadline fires first; a slow load still finishes and warms the cache
  });
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).host}`);
  return res.text();
}
export const json = async (url: string, init?: RequestInit) => JSON.parse(await http(url, init));

// Memory cache with in-flight de-duplication for big public feeds. Never written to disk; failures are not cached.
const cache = new Map<string, { at: number; p: Promise<any> }>();
export function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < config.feedCacheMs) return hit.p;
  const p = loader();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}
export const clearFeedCache = () => cache.clear();

export function rssItems(xml: string) {
  const $ = cheerio.load(xml, { xmlMode: true });
  return $("item").toArray().map((el) => ({
    title: $(el).find("title").first().text().trim(), link: $(el).find("link").first().text().trim(),
    description: $(el).find("description").first().text(), pubDate: $(el).find("pubDate").first().text(),
    region: $(el).find("region").first().text().trim(),
  }));
}
