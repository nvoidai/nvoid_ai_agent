import { COUNTRIES, TITLES } from "./catalog/index.js";
import { crawlDue } from "./crawl/crawler.js";
import { listCompanies, poolSize } from "./db.js";
import { runDiscovery } from "./discover/index.js";
import { findJobs } from "./query.js";
import { loadRegistry, saveRegistry } from "./registry.js";
import { seedCompanies } from "./seed.js";
import { config } from "./config.js";

const [cmd, ...a] = process.argv.slice(2);
if (cmd === "search") {
  // npm run search -- "nodejs developer" IN Noida
  const r = await findJobs({ title: a[0] ?? "", country: a[1], city: a[2], limit: 20 });
  console.log(`${r.total} jobs  (exact ${r.meta.exactMatches}, fallback: ${r.meta.fallback ?? "none"}, complete: ${r.meta.complete})`);
  console.table(Object.entries(r.meta.sources).map(([id, s]) => ({ source: id, status: s.status, jobs: s.count, ms: s.ms, error: s.error ?? "" })));
  console.table(r.jobs.map((j) => ({ score: j.score, title: j.title.slice(0, 40), company: (j.company ?? "").slice(0, 25), where: j.location.raw.slice(0, 28), match: `${j.match.title}/${j.match.location}`, source: j.source.id })));
  process.exit(0);
} else if (cmd === "catalog") {
  console.log(`${COUNTRIES.length} countries, ${COUNTRIES.reduce((n, c) => n + c.cities.length, 0)} cities, ${TITLES.length} job titles`);
  console.table(COUNTRIES.map((c) => ({ code: c.code, country: c.name, cities: c.cities.length })));
} else if (cmd === "boards-build") {
  // Builds data/boards.json: the list of company job boards (names only, no jobs). Optional booster for coverage.
  loadRegistry();
  console.log("seeding company names from", config.companiesFile);
  const s = await seedCompanies(config.companiesFile);
  console.log(`  ${s.added.length} boards found, ${s.missing.length} names not on a supported job board`);
  await runDiscovery({ log: console.log });
  console.log(`saved ${saveRegistry()} companies to ${config.boardsFile}`);
  process.exit(0);
} else if (cmd === "boards-check") {
  loadRegistry();
  console.log(`${listCompanies().length} companies listed; crawling into memory to check...`);
  const r = await crawlDue({ force: true, log: (x) => console.log(`${x.status === "ok" ? "OK " : "ERR"} ${x.company}: ${x.found} jobs ${x.status === "ok" ? "" : x.status}`) });
  console.log(`${r.length} crawled, ${poolSize()} jobs in memory`);
  process.exit(0);
} else {
  console.log('usage:\n  npm run search -- "nodejs developer" IN Noida     live search from the terminal\n  npm run catalog                                    countries, cities, titles\n  npm run boards:build                               (optional) build the company-board list for more coverage\n  npm run boards:check                               test those boards');
}
