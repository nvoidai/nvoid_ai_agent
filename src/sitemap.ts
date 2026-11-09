import { config } from "./config.js";
import { combos, COUNTRIES } from "./catalog/index.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]!));
export const URLS_PER_FILE = 45_000;
const cleanBase = (b?: string) => { try { const u = new URL(b || config.publicBaseUrl); return /^https?:$/.test(u.protocol) ? u.origin : new URL(config.publicBaseUrl).origin; } catch { return new URL(config.publicBaseUrl).origin; } };
const cleanTemplate = (t?: string) => (t && /^\/[\w\-{}/.]*$/.test(t) && t.includes("{title}") ? t : config.seoPathTemplate);

export const pathFor = (tpl: string, c: { title?: string; titleSlug: string; citySlug: string; countrySlug: string; countryCode: string }) =>
  tpl.replace("{country}", c.countrySlug).replace("{countryCode}", c.countryCode.toLowerCase()).replace("{city}", c.citySlug).replace("{title}", c.titleSlug);

export function sitemapIndex(opts: { base?: string; countries?: string[] }) {
  const base = cleanBase(opts.base), today = new Date().toISOString().slice(0, 10);
  const want = opts.countries?.length ? COUNTRIES.filter((c) => opts.countries!.includes(c.code)) : COUNTRIES;
  const entries = want.flatMap((c) => Array.from({ length: Math.ceil(combos(c.code).length / URLS_PER_FILE) }, (_, i) => `  <sitemap><loc>${esc(`${base}/sitemaps/${c.code}-${i + 1}.xml`)}</loc><lastmod>${today}</lastmod></sitemap>`));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</sitemapindex>\n`;
}

export function sitemapFile(cc: string, page: number, opts: { base?: string; template?: string }): string | null {
  const all = combos(cc);
  if (!all.length || page < 1 || (page - 1) * URLS_PER_FILE >= all.length) return null;
  const base = cleanBase(opts.base), tpl = cleanTemplate(opts.template), today = new Date().toISOString().slice(0, 10);
  const urls = all.slice((page - 1) * URLS_PER_FILE, page * URLS_PER_FILE)
    .map((c) => `  <url><loc>${esc(base + pathFor(tpl, c))}</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.6</priority></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}
