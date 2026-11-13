import { existsSync } from "node:fs";
import { config } from "../config.js";
import { importDomains } from "./domains.js";
import { mineCommonCrawl } from "./commoncrawl.js";
import { discoverByLocation } from "./web.js";

/** Grow the company pool automatically. Each strategy is independent: one failing never stops the others. */
export async function runDiscovery(opts: { cc?: boolean; web?: boolean; domains?: boolean; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const out: Record<string, unknown> = {};
  if (opts.cc ?? true) { log("Common Crawl: mining public job-board URLs..."); out.commonCrawl = await mineCommonCrawl({ log }).catch((e) => ({ error: e.message })); }
  if ((opts.domains ?? true) && existsSync(config.domainsFile)) { log("Company websites: finding careers pages..."); out.domains = await importDomains(config.domainsFile, log).catch((e) => ({ error: e.message })); }
  if (opts.web ?? config.webSearch) { log(`Web search: boards with jobs in ${config.discoverCities.join(", ")}...`); out.web = await discoverByLocation({ log }).catch((e) => ({ error: e.message })); }
  return out;
}
