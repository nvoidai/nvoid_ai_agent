# nvoid-jobs-api

A small, stateless job-search API. **You send a job title and a city; it returns public jobs for that exact input**, each with a
two-line summary and the link to the source. Nothing is stored: no database, no files, no sockets. Results are fetched live from public
sources and kept in a short memory cache so repeat requests take milliseconds.

```
GET /v1/jobs?title=nodejs developer&country=IN&city=Noida&page=1&limit=20
```

## Run
```bash
npm install
cp .env.example .env
npm run build && npm start               # or: npm run dev
npm run search -- "nodejs developer" IN Noida     # try it from the terminal
npm test                                 # 60+ checks against a mock internet
```
Needs Node >= 22.13. No keys required.

## Response
```jsonc
{
  "query":  { "title": "Node.js Developer", "titleSlug": "nodejs-developer", "category": "Software Engineering",
              "country": { "code": "IN", "name": "India" }, "city": { "name": "Noida", "slug": "noida" }, "remote": true, "sort": "relevance" },
  "page": 1, "limit": 20, "total": 137, "totalPages": 7, "hasNext": true, "hasPrev": false,
  "meta": {
    "exactMatches": 42,
    "fallback": null,                        // null | "nearby" | "country" | "remote" | "related_title"  (only when exact results are scarce)
    "counts": { "exact": 42, "nearby": 18, "country": 30, "remote": 40, "relatedTitle": 7 },
    "complete": true, "cached": false, "stale": false, "generatedAt": "...", "expiresAt": "...",
    "sources": { "remotive": { "status": "ok", "count": 3, "ms": 240 }, "himalayas": { "status": "error", "count": 0, "ms": 90, "error": "500 himalayas.app" } },
    "notes": []
  },
  "jobs": [{
    "id": "f1a706611c80ba7d", "title": "Node.js Developer", "company": "Acme",
    "location": { "raw": "Noida, Uttar Pradesh, India", "city": "Noida", "countryCode": "IN" },
    "remote": false,
    "match": { "title": "exact", "location": "exact" },       // title: exact | related    location: exact | nearby | country | remote | unknown
    "score": 95.0,
    "summary": "Build APIs with Node.js and Express. Great team.",   // at most two sentences; no full description
    "postedAt": "2026-11-02T07:00:00.000Z", "employmentType": "full_time",
    "salary": { "min": 250000, "max": 350000, "currency": "INR", "raw": null },
    "source": { "id": "remotive", "name": "Remotive", "type": "feed" },
    "url": "https://source-site/job/123"                 // the source link: details and applying happen there
  }]
}
```
Parameters: `title` (required), `country` (code, name, slug or native name: `IN`, `india`, `Россия`), `city` (any alias: `Bangalore`, `Gurugram`, `Москва`, `Delhi NCR`),
`page`, `limit` (max 50), `remote=false` (hide remote-only jobs), `sort=relevance|date`, `jsonld=true` (adds a schema.org `ItemList`).
SEO-friendly path form: `/v1/jobs/india/noida/nodejs-developer` (`all` = no city). Titles accept slugs. Paging is consistent: pages come from one cached, ranked list.

## "Never fails": how it behaves
1. Every source runs in parallel with its own timeout. A slow or broken source is reported in `meta.sources` and never delays or breaks the answer. You get HTTP 200 with what is available, by `FAST_DEADLINE_MS`; slow sources finish in the background and complete the cache for the next request (`meta.complete`).
2. Results are ranked: exact city, then nearby (Noida for Delhi), then the rest of the country, then open remote jobs. Jobs located in another country, or "Remote - Germany" for an Indian search, are never shown.
3. If exact results are scarce (`MIN_RESULTS`), it also searches the related title (the category's core title, or the title's core word: "underwater welder" -> "welder"). Those jobs are labelled `match.title: "related"` and `meta.fallback: "related_title"`.
4. If every source is down, the last good result is served (`meta.stale: true`, up to `STALE_MAX_HOURS`).
5. Unknown country/city/title is accepted and noted, never rejected. The country is inferred from the city when possible.
6. If the web really has nothing, you get an empty list with a note. The API never invents jobs.

## Catalog (for your pages and sitemap)
26 countries, 296 cities, 387 job titles in 18 categories. `npm run catalog` prints it.
| Endpoint | Returns |
|---|---|
| `GET /v1/catalog/countries` | countries with codes, slugs, currency |
| `GET /v1/catalog/countries/IN/cities` | cities (with `popular` flag) |
| `GET /v1/catalog/titles?category=&q=&page=&limit=` | titles with slugs |
| `GET /v1/catalog/categories` | the 18 categories |
| `GET /v1/catalog/combos?country=IN&page=&limit=` | every title x city for a country with a ready `path` for your pages |
| `GET /sitemap-index.xml?base=https://nvoidai.com&countries=IN,AE` | sitemap index, one file per country |
| `GET /sitemaps/IN-1.xml?base=https://nvoidai.com&template=/jobs/{country}/{city}/{title}` | sitemap: one `<url>` per title x city |

Sitemap files list the combinations (8,514 for India); fetch them at build time and serve them from your own domain.
SEO notes: use `ItemList` markup (`jsonld=true`) on listing pages; `JobPosting` markup is only correct on a page where the job can be applied for. Avoid indexing pages with no results: skip a combination when `meta.counts.exact` is 0, or mark the page `noindex`.

## Sources (all keyless and public)
| Where | Sources |
|---|---|
| Every country | Remotive, Remote OK, We Work Remotely, Working Nomads, Himalayas, Jobicy (remote/worldwide jobs) |
| Germany | Bundesagentur für Arbeit (full German job market), Arbeitnow |
| Singapore | MyCareersFuture (government portal) |
| Russia, Kazakhstan, Ukraine | hh.ru API (city + whole country, Russian title variants), DOU.ua feed for Ukraine |
| US, UK, Canada | The Muse |
| India, Gulf, Pakistan, Australia and the rest | free web search for public job pages on company job boards (Greenhouse, Lever, Ashby, Workable and others), read through their structured data |
| Optional | company boards kept in RAM (below) |

## No storage
Nothing is written to disk. Results live in a memory cache (`CACHE_TTL_MINUTES`, bounded by `CACHE_MAX_ENTRIES`) and are lost on restart.
Optional coverage booster: `npm run boards:build` discovers thousands of company job boards (Common Crawl, web search, company websites; see `seeds/`)
and saves **a list of companies** to `data/boards.json` (no jobs). At start the server loads those companies' jobs into **RAM only** and refreshes them hourly,
so searches can include them instantly. Skip this and the API still works from the live sources.

## Honest limits
- The dominant job portals in India, the Gulf, Pakistan and Australia (Naukri, LinkedIn, Indeed, Bayt, Rozee, Seek...) require login and block automated access, and their terms forbid scraping, so they are not sources. For those countries results come from remote feeds, web search of company job boards, and the optional company-board list. Expect fewer exact local matches there than in Germany, Singapore or Russia, where a national or open API exists. `meta.counts` and `match` show exactly what you got.
- All sources were tested against mock responses shaped like the real ones, not the live sites. If a site changed its format, that source shows `error` in `meta.sources` and the rest keep working.
- "Complete" means complete for what these public sources expose, not every job on the internet.
- A city can appear under a different spelling in a source; `src/catalog/countries.ts` is where to add aliases and cities, `src/catalog/titles.ts` for titles.
