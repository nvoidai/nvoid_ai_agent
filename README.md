# nvoid-jobs-agent

Collects public jobs from company career pages and open job feeds in **10 countries**, cleans and de-duplicates them, keeps them in **Redis**, and serves them through **five endpoints**: search, job details, stats, and recommendations.

**Countries:** India · United States · United Kingdom · Canada · Australia · Germany · Singapore · United Arab Emirates · Saudi Arabia · Pakistan — with every state / province / region (36 + 51 + 4 + 13 + 8 + 16 + 1 + 7 + 13 + 7) and 481 cities mapped to them.

```
 company job boards (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, ...)   ┐
 national job APIs (Germany: Bundesagentur für Arbeit, Singapore: MyCareersFuture)         ├─► worker ─► Redis ─► the 4 endpoints
 open feeds (The Muse, Remotive, Remote OK, WWR, Himalayas, Jobicy, Arbeitnow, ...)        │  (queue, clean,   (indexes)   (your apps send
 public career pages with schema.org JobPosting                                            ┘   de-duplicate)                 x-api-key)
```
The API only reads Redis (milliseconds); a background worker keeps it full. Nothing is searched while a user waits.

### PostgreSQL job storage and Redis migration

The PostgreSQL database is `career`; the jobs table is `monalisa.agent_jobs` (database.schema.table). Redis remains the crawler control plane for scheduled tasks, queues, worker heartbeats, rate limits and run history. Job records move to PostgreSQL after the migration is verified.

#### 1. Prepare the database

The agent now applies the idempotent `sql/001_postgres_job_storage.sql` schema changes automatically on startup and before backfill/verification. It creates the schema/table if missing, adds full `description` and `quality` fields plus crawler lifecycle/deduplication fields, and widens `job_type` and `level` to TEXT. You can also run `npm run db:migrate` explicitly. No manual SQL execution is required.

Set these values in the VPS `.env` (never commit the real `.env`):

```env
NVOID_JOBS_DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/career
NVOID_JOBS_PG_POOL_MAX=5
NVOID_JOBS_PG_CONNECTION_TIMEOUT_MS=5000
NVOID_JOBS_STORAGE_MODE=mirror
```

URL-encode special characters in the password. Keep real credentials out of Git.

#### 2. Mirror new jobs and backfill existing Redis jobs

Deploy with `NVOID_JOBS_STORAGE_MODE=mirror`. In mirror mode, existing API reads remain Redis-backed, while accepted crawler jobs are written to Redis and PostgreSQL. The backfill scans every Redis `job:*` record key in batches (not only the `z:all` search index), loads each job record and its gzipped `jd:{id}` description, and upserts both into `career.monalisa.agent_jobs`.

From the VPS application directory (no Docker required):

```bash
npm run db:backfill
npm run db:verify
```

Backfill is idempotent and safe to rerun. It does not delete Redis records. Verification scans every Redis `job:*` record, every `jd:*` full-description blob and every legacy `z:all` member. It reports PostgreSQL counts and any missing/mismatched records or descriptions. Do not cut over while `safeToCutover` is false.

After verification succeeds, build the search indexes once, before API cutover:

Execute `sql/002_postgres_job_indexes.sql` in database `career`, then run:

```sql
ANALYZE monalisa.agent_jobs;
```

This index migration is intentionally separate so the multi-million-row backfill does not pay index-maintenance cost on every insert.

#### 3. Switch the existing API and crawler to PostgreSQL

Only after verification reports `safeToCutover: true`, set:

```env
NVOID_JOBS_STORAGE_MODE=postgres
```

Restart only the agent PM2 process. In PostgreSQL mode, the existing `/agent/crawl`, legacy `/agent/crwal`, `/agent/crawl/jobs/:id`, `/agent/recommend` and `/agent/stats` routes keep their response formats but read job data from PostgreSQL. New accepted crawler jobs, updates, board closures and expiry cleanup are handled in PostgreSQL. Redis continues to run queue scheduling, worker state, rate limits and task history.

#### 4. Remove only Redis job data (final cleanup)

After the service is running in PostgreSQL mode, verify again. Only then run:

```bash
npm run db:verify
npm run db:purge-redis-jobs -- --confirm=DELETE-REDIS-JOB-DATA
```

The purge command independently verifies coverage and refuses to run if indexed Redis jobs or available descriptions are missing from PostgreSQL. It removes only the agent's job records, descriptions and job search indexes; it preserves the scheduler, queue, worker heartbeat, rate limits, crawl history and company registry. Never use Redis `FLUSHALL` or `FLUSHDB`.

## The API

Base URL `https://agent.nvoidai.com`. Every request: header `x-api-key: <API_KEY>` (or `Authorization: Bearer <API_KEY>`). Full spec: `docs/openapi.yaml`.

| Method | URL | |
|---|---|---|
| GET | `/agent/crawl` | search; defaults `page=0`, `size=50` (max 100) |
| GET | `/agent/crwal` | the same (legacy spelling) |
| GET | `/agent/crawl/jobs/{id}` | one job with its full text |
| GET | `/agent/stats` | health, connections, what is stored, sources and their counts |
| GET | `/agent/recommend` | the jobs that fit a person's wishes, best fit first, always live; `since` returns only what is new |

Parameters of `/agent/crawl` (names are not case-sensitive): `jobTitle`, `location`, `jobType`, `country`, `salary`, `companyName`, `page`, `size`.

```bash
curl -G https://agent.nvoidai.com/agent/crawl -H "x-api-key: $KEY" \
  --data-urlencode "jobTitle=java developer" --data-urlencode "location=Texas" \
  --data-urlencode "country=US" --data-urlencode "salary=100000-150000" --data-urlencode "jobType=full-time" \
  --data-urlencode "page=0" --data-urlencode "size=50"
```
| Parameter | Meaning |
|---|---|
| `jobTitle` | role; synonyms work ("engineer" = "developer"); a place inside it ("java developer in pune") is understood |
| `location` | a **city**, a **state / province / region** ("Texas", "Bavaria", "Maharashtra", "TX" with a country), a country, or "Remote" |
| `country` | `IN US GB CA AU DE SG AE SA PK` (code or name); anything else is a 400 |
| `jobType` | `full-time part-time contract internship freelance temporary` or `remote hybrid onsite` |
| `salary` | **annual** pay in the currency of the country (needs a country): `100000-150000`, `100000+`, `-150000`, `120k-150k`; India also `10-20` = 10-20 lakh a year. A job matches when its pay range overlaps |
| `companyName` | `razorpay`, `Tata` (prefix: every company starting with it) |

Response: `{ page, size, total, totalPages, hasNext, hasPrev, jobs: [...], meta: { query, notes, tookMs } }`. A job has `id, title, company, location{raw, city, state, country, countryName}, remote, workMode, jobType, level, experience, salary{min, max, currency, period, label}, skills, summary, postedAt, firstSeen, validThrough, source{id, name}, url, applyUrl`; `/agent/crawl/jobs/{id}` adds `description` (clean text) and `quality`.
Errors are `{ "error": { "code", "message" } }`: `invalid_page`, `invalid_size`, `invalid_country`, `invalid_jobType`, `invalid_salary` (400), `unauthorized` (401), `not_found` (404), `rate_limited` (429).

## Recommendations: `GET /agent/recommend`

Give it what a person wants; it returns the matching jobs, **best fit first**, from the live index (a job found a second ago is in it).

```bash
curl -G https://agent.nvoidai.com/agent/recommend -H "x-api-key: $KEY" \
  --data-urlencode "jobTitle=java developer" --data-urlencode "location=Pune" --data-urlencode "country=IN" \
  --data-urlencode "salary=10-20" --data-urlencode "jobType=full-time" --data-urlencode "noticePeriod=30 days" \
  --data-urlencode "page=0" --data-urlencode "size=50"
```
| Parameter | |
|---|---|
| `jobTitle`, `location`, `country` | at least one is required |
| `salary` | as in `/agent/crawl`: annual, in the country's currency (`10-20` = 10-20 lakh in India) |
| `jobType` | as in `/agent/crawl` |
| `noticePeriod` | the person's notice period: `30`, `30 days`, `2 months`, `immediate` |
| `since` | an ISO date-time or epoch ms: only jobs **we found after it** |
| `page`, `size` | `page=0`, `size=50` (max 100) |

Every job comes with `match: { score (0-100), reasons[], title, location, salary, notice }`, for example `"Matches your job title"`, `"In Pune"`, `"Pays ₹12–18 LPA"`, `"Accepts a notice period of up to 30 days"`, `"Found today"`.
How it ranks: title 40, location 25 (the city itself, then nearby cities, then the state / country), salary 15, notice period 10, freshness 10 (when we found the job); only the things the person asked for count. A job that **pays less than the minimum** or **says it cannot wait that long** is left out (counted in `meta.excluded`); a job that does not state its pay or notice period is kept but ranks lower, because most postings say nothing about either. `noticePeriodDays` on a job is the longest notice period the posting accepts, read from its text ("immediate joiners only" = 0, "notice period up to 30 days" = 30), `null` when it is not stated.

**Keeping a person's list up to date.** Save the person's wishes in your app. The response has `asOf` (the moment the answer was taken). On the next visit, or from a timer, call again with `since=<that asOf>`: you get only the jobs found in between (with their fit), `newSinceLastCall` counts them, and you append them to the person's list. A plain call (no `since`) always returns the full, current ranked list. The newest 500 jobs that pass the hard filters are ranked (`meta.truncated` says when more exist).

## What is stored, and what is not

A job is stored only if it passes these rules (and `/agent/stats` → `quality` shows how many were kept out and why):

- **Where:** its location is in one of the 10 countries, or it is a remote job that can be done from one (worldwide / APAC / EMEA / "Remote - USA" ...). Plain "Remote", unreadable places and other countries are rejected.
- **Fresh:** its own date is not older than `MAX_AGE_DAYS` (45) and it is not past `validThrough`; a job no crawl has seen for `EXPIRE_AFTER_DAYS` (14) is removed; a job taken off its board is removed at once.
- **Clean:** titles lose ids, emoji, "- Austin", "(Remote)", shouting. Pay-to-work, earn-per-day, gift-card / wire-transfer and similar scams are rejected (`MIN_QUALITY`).
- **No duplicates:** the same URL, or the same employer + title + place from different sources (legal suffixes ignored), is kept once.
- **Labelled:** state / province, city, salary (annual, in the posting's currency: INR USD GBP CAD AUD EUR SGD AED SAR PKR; monthly and hourly pay is annualised), job type, work mode, level, years of experience, skills. Places that share a name are kept apart (Portland OR / ME, Birmingham UK / AL, Hyderabad India / Pakistan, London UK / Ontario).

## Run it

```bash
npm install
cp .env.example .env            # put API_KEY (and ADMIN_API_KEY) in it
docker run -d --name redis -p 6379:6379 redis:7-alpine redis-server --appendonly yes --maxmemory 4gb --maxmemory-policy noeviction
npm run dev                     # API + crawler together
```
or `docker compose up -d --build` (Redis + API + worker). Production: `npm run build`, then `npm start` (or `start:api` and `start:worker` as two processes). Node >= 22.13, Redis >= 6.2.

First data: `npm run crawl` (every company board + feed now; it stops by itself) or `npm run crawl -- all` (also every skill x place task and board discovery: long). Then `npm run status` / `npm run stats`. The server crawls on its own schedule afterwards.

Main settings (all optional, see `.env.example`): `FOCUS_COUNTRIES` (default the 10; `IN` = India only), `TARGET_PER_COUNTRY` (300000, the goal shown in stats), `MAX_AGE_DAYS`, `MIN_QUALITY`, `STORE_DESCRIPTION` (keep the full text, default on), `COMPANIES_FILE` (comma-separated seed files), `WORKER_CONCURRENCY`, `RATE_PER_MINUTE`.

## Honest numbers: what "300,000 per country" needs

**I could not reach the real job sites from where this was built**, so the crawlers are tested against a mock internet plus real Redis (`npm test`), using each service's documented response shape, not against the live sites. The first real numbers are the ones `GET /agent/stats` shows on your server: `countries[].jobs` against `target`. Show investors that live number, not a plan.

What each country can realistically give from free public sources (an expectation, not a measurement):

| Country | Main source | Expectation |
|---|---|---|
| Germany | **Bundesagentur für Arbeit**, the national job API, walked in slices (every skill x every one of 46 cities) | the one country where 300,000+ is plausible |
| Singapore | MyCareersFuture (government portal) | the size of that portal: tens of thousands |
| United States | company boards (293 seeded employers + weekly discovery), The Muse | grows with the number of boards found; the biggest of the rest |
| UK, Canada | company boards, The Muse | thousands to low tens of thousands |
| India, Australia | company boards only | thousands to low tens of thousands |
| UAE, Saudi Arabia, Pakistan | company boards of employers with offices there | thin: their jobs live on local portals |

Naukri, LinkedIn, Indeed, Apna, Foundit, Bayt, Rozee and similar portals are **not crawled**: they need login, block bots and forbid scraping; one dated "300,000 per country" through them would be a legal risk, not an asset.
The main lever is **more real employers**: add names to `seeds/*.txt` (`Name` or `Name | https://careers-url`); each adds its jobs. `/agent/stats` shows which countries lag.

Sizing, measured with synthetic data (`npm run bench -- 60000`): 4.0 KB of Redis per job including a short full text (60,000 jobs = 235 MB), queries in 1 to 11 ms. Real descriptions are longer and add roughly 1-2 KB each (gzipped), so plan 5-6 KB per job: 4 GB holds ~700,000 jobs; 30 lakh jobs (3 lakh x 10 countries) would need ~16 GB.

## Files

`src/app.ts` the endpoints · `src/recommend.ts` ranking · `src/search.ts` query engine · `src/stats.ts` the stats report · `src/indexing.ts` clean + index · `src/normalize.ts` salary, titles, type, level, quality · `src/geo.ts` countries, states, cities · `src/catalog/` 373 skills, 387 titles, the 10 countries with states and cities · `src/store.ts` Redis writes and cleanup · `src/worker/` queue, tasks · `src/sources/` feeds and national APIs · `src/crawl/` company-board clients and career-page reader · `seeds/` employers per country · `test/` four suites (`npm test`) · `scripts/bench.ts` load test.

Security: the `API_KEY` and `ADMIN_API_KEY` in `.env` are yours; if the project zip was ever shared, rotate them.
