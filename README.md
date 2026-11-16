# nvoid-jobs-agent

Crawls public jobs from all over the internet into **Redis**, and serves them through **one API**.

```
GET /agent/crawl                                           every job, newest first (paginated)
GET /agent/crawl?jobtitle=java developer&location=noida    only matching jobs, read from Redis in milliseconds
```

The old version searched the internet *while the user waited* (a few seconds, then gave up), so results were thin. This version
**collects first, searches later**: a background crawler keeps Redis full; the API only reads Redis.

```
 company job boards (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, ...)   ┐
 public feeds (Remotive, Remote OK, WWR, Himalayas, Jobicy, Arbeitnow, The Muse, ...)      ├─► worker ─► Redis ─► /agent/crawl
 skill x place searches: 373 skills x country sources x popular cities                     │   (queue,      (indexes)   (your apps
 optional: web search for public job pages                                                ┘    dedupe,                 send x-api-key)
                                                                                                expiry)
```

## Run it

```bash
npm install
cp .env.example .env            # put your API_KEY in it
docker run -d --name redis -p 6379:6379 redis:7-alpine redis-server --appendonly yes --maxmemory 1gb --maxmemory-policy noeviction
npm run dev                     # API + crawler together
```
Or `docker compose up -d --build` (Redis + API + worker; put `API_KEY` and `ADMIN_API_KEY` in a `.env` next to it).
Production: `npm run build`, then `npm start` (or run `start:api` and `start:worker` as two processes).
Node >= 22.13, Redis >= 6.2.

First data: `npm run crawl` (all company boards + feeds now; it stops by itself) or `npm run crawl -- all` (also every skill x place task and board discovery, long). Then `npm run status` (which sources work or fail) and `npm run unresolved` (jobs whose country was not recognised).
The server crawls on its own schedule afterwards; you do not have to run anything by hand.

## Connect your other project

Base URL = where this runs (e.g. `https://jobs-api.nvoidai.com`), key = your `API_KEY`. Send it as a header. Call it from your server
(Next.js route handler, Spring Boot, ...), not from the browser, so the key stays secret.

```bash
curl -H "x-api-key: YOUR_KEY" "https://jobs-api.nvoidai.com/agent/crawl?jobtitle=java%20developer&location=noida&page=1&limit=20"
```
```ts
// Next.js (server side)
const r = await fetch(`${process.env.JOBS_API_URL}/agent/crawl?` + new URLSearchParams({ jobtitle, location, page: "1" }),
  { headers: { "x-api-key": process.env.JOBS_API_KEY! }, next: { revalidate: 60 } });
const { jobs, total, hasNext } = await r.json();
```
`Authorization: Bearer YOUR_KEY` also works. `/agent/crwal` is accepted as an alias.

## `GET /agent/crawl`

| Param | Meaning |
|---|---|
| `jobtitle` (or `title`, `q`) | free text. `java developer`, `nodejs`, `accountant`. Synonyms work (engineer = developer). "java developer in noida" is split automatically |
| `location` (or `city`) | any city, alias or area: `noida`, `Bangalore`, `Gurugram`, `Delhi NCR`, `Hinjewadi`. Exact city first, then nearby cities (Noida → Gurugram, Delhi) |
| `country` | `IN`, `india`, `Deutschland`, `UAE` ... |
| `skill` | one or more of the 373 skills: `skill=spring boot,postgresql` (all must match). List: `/agent/skills` |
| `company`, `source` | filter by company name / source (`greenhouse`, `lever`, `remotive` ...) |
| `remote` | with a location, remote jobs are hidden. `remote=include` adds them after local ones, `remote=only` shows only remote |
| `posted` | only jobs from the last N days |
| `page`, `limit` (or `size`) | `limit` default 20, max 100; `size` is an alias |

No parameters at all = everything, newest first.
Each job: `id, title, company, location{raw,city,countryCode}, remote, skills[], summary (2 lines), postedAt, employmentType, salary, source, url, applyUrl, match{title,location}`.
`meta.tiers` tells you how many were exact / nearby / remote; `meta.relaxed` is true when no job had every word of the title (then you get the specific words, labelled `related`).
When a search finds nothing, an on-demand crawl for it is queued (`meta.crawlQueued`), so the next person gets results.

Other endpoints: `/agent/jobs/:id`, `/agent/stats` (jobs by source and country, progress to `TARGET_JOBS`, Redis memory), `/agent/skills`, `/agent/locations?country=IN`,
`/agent/crawl/status` (queue, last runs), `POST /agent/crawl/run {"kinds":["board","feed","skill","discover"]}` (admin key only), `/health` (open, no data),
plus the older `/v1/jobs`, `/v1/catalog/*` and sitemap endpoints for your SEO pages.

## For your AI agent (RAG): `/agent/match`

Your agent should not make jobs up: it should retrieve real ones, then answer from them. `POST /agent/match` is that retrieval step. Send a career profile, get the best-fitting jobs
with a score, why each fits, and a text block you can paste straight into the LLM prompt:

```bash
curl -X POST https://jobs-api.nvoidai.com/agent/match -H "x-api-key: YOUR_KEY" -H "content-type: application/json" \
  -d '{"text":"Backend developer, 5 years Java, Spring Boot, PostgreSQL, AWS. Based in Noida.","limit":10,"context":true}'
```
Fields: `text` (resume/profile; skills, job titles and the city are found in it), `skills[]`, `titles[]`, `location`, `country`, `remote`, `limit` (max 50), `context` (true = also return the prompt-ready block).
Each job comes back with `score` (0-100), `matchedSkills`, `missingSkills` (what the job asks that the profile lacks) and `why`. `GET /agent/match?skills=flutter,dart&location=pune` works too.
Scoring: 45% skill overlap, 25% title fit, 20% location (exact > nearby > remote), 10% freshness.

I did not add vector/embedding search: it needs an embedding model plus Redis Stack, and for jobs (keyword-heavy text with a fixed skill vocabulary) the skill and title indexes
give the same answers faster and predictably. If you later want "find jobs similar to this paragraph" matching, that is the point to add embeddings.

## How it reaches 100,000+ jobs

Volume comes from **company job boards**: one request to a Greenhouse/Lever/Ashby/Workday board returns all of that company's jobs (Workday sites hold thousands).
So the crawler (1) reads `seeds/companies.txt` and `seeds/domains.txt`, (2) **discovers more boards** from Common Crawl every week, (3) fetches every board
every 12 h, (4) adds the open public feeds, and (5) runs 373 skills x country sources x popular cities. `/agent/stats` shows where you are.
Add employers to `seeds/companies.txt` (`Name` or `Name | https://careers-url`): each one adds its jobs.

Index hygiene is automatic: a job that disappears from its board is removed at once; anything no crawl has seen for 14 days is swept; the same job on two sources is stored once.

**Measured here (real Redis 7, synthetic data):** 120,000 jobs ingest at ~3,000 jobs/s and use ~340 MB; queries take 0.3 to 15 ms (e.g. "developer in Delhi NCR" over 7,900 matches = 15 ms).
Plan Redis memory at about 3 KB per job (1 GB = ~300k jobs).

## Honest limits

- **I could not reach the real job sites from my sandbox**, so every crawler is tested against a mock internet plus real Redis (`npm test`, three suites), using each service's documented response shape, and not against the live sites.
  If a site changed its format, that source shows an error in `/agent/crawl/status` and the others keep going. Run `npm run crawl` on your server first and read the output.
- Whether you reach 100k depends on how many boards discovery finds on your server. Check `/agent/stats` after the first day; if it is low, add more employers to the seed files.
- Naukri, LinkedIn, Indeed, Apna, Bayt, Rozee and similar sites are **not crawled**: they require login, block bots and forbid scraping in their terms. (Your old `seeds/sites.txt` pointed at Naukri/Indeed; it is not used and was removed.)
- For India, UAE, Saudi, Pakistan and Australia there is no open national job API, so those jobs come from company boards (many Indian employers use Workday/Greenhouse/Lever) and remote feeds.
  Germany, Singapore, Russia, Ukraine and Kazakhstan also get national sources.
- Remotive asks API users to fetch at most a few times a day; it is crawled every 12 h.
- Rotate the API key that was in the `.env` of the zip you shared with me. It is no longer used here.

## Files
`src/search.ts` query engine · `src/store.ts` Redis writes and cleanup · `src/indexing.ts` normalising and index keys · `src/worker/` queue, tasks, workers ·
`src/sources/` feeds and search sources · `src/crawl/` ATS clients and career-page reader · `src/catalog/` 373 skills, 387 titles, 26 countries ·
`test/e2e.test.ts` end-to-end test · `scripts/bench.ts` load test (`npm run bench -- 120000`).
