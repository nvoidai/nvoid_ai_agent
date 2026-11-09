import * as cheerio from "cheerio";
import { config } from "../config.js";
import { http, sleep } from "./util.js";

let chain: Promise<unknown> = Promise.resolve();
/** One web search at a time, spaced out, so the free search endpoint is never hammered. */
export const ddgGate = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = chain.then(() => sleep(config.webGapMs)).then(fn);
  chain = run.catch(() => undefined);
  return run;
};
export async function ddgSearch(dork: string, offset = 0) {
  const form: Record<string, string> = { q: dork };
  if (offset > 0) form.s = String(offset);
  const html = await http(config.urls.ddg, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const $ = cheerio.load(html);
  const out: { title: string; url: string; snippet: string }[] = [];
  $(".result").each((_, el) => {
    const a = $(el).find("a.result__a").first(), href = a.attr("href");
    if (!href) return;
    try {
      const u = new URL(href.startsWith("//") ? "https:" + href : href, "https://duckduckgo.com");
      out.push({ title: a.text().trim(), url: u.searchParams.get("uddg") ?? u.href, snippet: $(el).find(".result__snippet").text().trim() });
    } catch { /* bad link */ }
  });
  return out;
}
