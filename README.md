# Job Agent Worker

A NestJS service for global job discovery and application orchestration. It runs Nvoid's own public-web crawler, extracts and ranks real public job postings locally, and processes reviewable application work through a distributed BullMQ queue. Browser workflows use Playwright.

This is a separate worker service. Keep your existing Next.js frontend and Spring Boot API. The worker exposes internal endpoints protected by `x-agent-api-key` and can post job/application events back to the backend.

## Live job discovery

The default runtime configuration enables Nvoid's local `public-web-crawler` plus thirteen public job-search MCP connectors that do not require API keys for their public search tools: Jobicy, Himalayas, MetaIntro, JobsByLevel, JobYap, Youth4work, JobDataLake, AI Dev Jobs, Headcount Labs, Destava, Ocean of Jobs, CareJobs.Now and MetroHires. Remote MCP services are third-party data sources, so their uptime and coverage are independent of Nvoid. The worker reports each source's connection and search result separately. OAuth-gated services such as Openings and browser-impersonation packages such as LinkedIn MCP Zero are not enabled; the worker does not bypass login, CAPTCHA, or site access controls.

### Discover and crawl real public job pages

For each job-title and location request, the crawler expands a bounded set of relevant title/skill/location queries, searches ordinary public HTML result pages, follows result URLs to the original public job pages, and also discovers individual postings linked from employer career pages and structured `schema.org/JobPosting` data. Search-page results are URL-discovery hints only; they are never treated as extracted job records.

The crawler reads accessible job pages directly, using regular HTTP first and optional Playwright rendering when a page requires browser-side rendering. The country-wise catalogue in `config/job-sites.json` contains 80 job sites and employer ATS destinations across India, the United States, the United Kingdom, Canada, Australia, Germany, Singapore, the UAE, Pakistan, and global remote hiring. For a country-specific query, Nvoid targets that country's sites plus global remote sites; for worldwide searches it targets the global remote group. This catalogue is a discovery target list, not 80 independent MCP connections. Search-engine discovery must return an original listing URL before the crawler can fetch that site's page.

Each result is based on the fetched page. Nvoid extracts job title, employer, actual listed location or evidenced remote eligibility, description, salary, experience, employment type, published date, expiry date and an application link when those values are present. Missing details remain unknown; search snippets are not used to fabricate salary, experience, company or location. A successful HTTP fetch does not prove that an employer is still accepting applications, so application availability stays `unverified` unless the page itself provides reliable closed/expired evidence.

Every discovered URL receives a diagnostic record with the original URL, search query and discovery source, HTTP status, crawl status, extraction method, fields extracted, fields not found, rejection/failure reason and duration. The aggregate report includes search-page failures, URLs discovered, pages crawled, matched jobs and counts for blocked, failed, irrelevant and expired pages.

The search engines are used only as ordinary public-web HTML discovery pages, not as job-data APIs. Those sites and job destinations may throttle or block automated access. Nvoid honours robots rules, applies per-host throttling, and does not bypass login walls, CAPTCHA, paywalls or other access controls. Results depend on the publicly discoverable pages and their access rules; a configured page/result limit is a ceiling, not a promise of a fixed number of jobs.

### No hosted AI or job-data API in candidate job discovery

Query planning, local crawling, normalization, relevance matching, deduplication and ranking run in the Nvoid worker. Public MCP connectors provide additional job-search results without API keys; Nvoid does not use paid job-data APIs in this configuration. The crawler uses ordinary public HTML for discovery and fetches original public job pages directly. Salary, experience, notice period and dates remain unknown when the source does not publish them.

The optional model configuration is reserved for local cover-letter drafting; remote and hosted model endpoints are disabled.

### Runtime connection boundary

The worker loads only the repository-owned `config/mcp-servers.json` file. The configuration loader ignores `MCP_SERVERS_CONFIG`, permits the fixed local Nvoid crawler and validated public HTTPS MCP endpoints, and rejects insecure HTTP endpoints or remote MCP URLs containing embedded credentials. The MCP client is an internal process boundary for Nvoid's own crawler; it does not connect to a third-party job provider.

## Features

- Multi-source job discovery through nine free public MCP connectors plus Nvoid's local stdio crawler.
- Country-aware discovery targets across 80 job sites, role/location query expansion, career-page link following, and bounded per-domain crawling.
- Structured extraction from schema.org JobPosting markup, public HTML, and optional Playwright-rendered pages.
- Per-URL crawl diagnostics with HTTP status, extraction method, fields found/missing, rejection reason, and source-page URL.
- Normalized job records, deterministic local matching and ranking, and duplicate detection across public job sites.
- One-call run workflow: discover and crawl public job pages, rank extracted results, then enqueue eligible jobs.
- BullMQ queue backed by Redis, concurrency controls, retained task results, and deterministic IDs to reduce duplicate submissions per user.
- Playwright career-site workflow with form-field mapping, optional resume upload from a mounted private directory, screenshot artifacts, and CAPTCHA/login/assessment handoff.
- Auto-submit off by default. Browser submission needs both an explicit task flag and an exact destination-domain allowlist.
- Backend job import and application status callbacks with configurable paths.
- Optional local OpenAI-compatible model endpoint for cover-letter drafting. Job discovery and ranking never call a hosted model.
- API key protection, URL safety checks, no password collection, no CAPTCHA bypass, and no automatic retry after potentially uncertain submission.

## Requirements

- Node.js 22+
- Redis 7+
- No paid job-data API key is required for the nine configured public MCP endpoints; those remote services still remain independent third-party sources
- Chromium for Playwright (`npx playwright install chromium`)

## Local development

Use Node.js 22+, Redis 7+, and Chromium for browser workflows. The default config enables the local Nvoid crawler and nine public remote MCP search sources. The configured public search tools require no API keys. Keep `AUTO_SUBMIT_ENABLED=false` while testing.

Create `.env` only if it does not already exist, then set a private `AGENT_API_KEY`:

```bash
test -f .env || cp .env.example .env
npm ci
npx playwright install chromium
```

Make sure Redis is running locally and `redis-cli ping` returns `PONG`. If Docker is unavailable, install Redis 7 using your Linux distribution's package manager and start its service. Keep `REDIS_HOST=127.0.0.1` and `REDIS_PORT=6379` for this setup.

Start the worker:

```bash
npm run start:dev
```

The API listens on port `3100` by default. Health is available without an API key at `GET /api/health`. Protected endpoints require `x-agent-api-key` with the value of `AGENT_API_KEY`.

### Run live public job-page discovery

The search pipeline executes each connected public MCP search tool and the built-in Nvoid crawler for the supplied job title and location. It normalizes, matches and deduplicates results locally, then fetches supported job-detail tools for up to five leading records per source. The crawler separately discovers original public listing URLs from the country-aware site catalogue and reads permitted pages directly. A failed source does not silently become a successful source; its connection or search error is returned in diagnostics.

Run the worker and then:

```bash
npm run smoke:test
```

The smoke test uses the active worker configuration. The crawler reports search-engine pages that failed, job pages blocked by robots.txt, HTTP failures, irrelevant or expired listings, fields extracted, fields not published, and links to the original pages. It never fills missing salary, experience, company, or date values from guesses or search snippets.

For the local crawler, DuckDuckGo is only a public HTML URL-discovery route; it is not the only source of job data. The crawler checks complete URL paths and queries against robots.txt before every request. Bing and Google search-result paths remain excluded because their published robots rules disallow automated access. Search engines and job sites may still rate-limit or block automated access. Nvoid reports those outcomes and does not bypass login walls, CAPTCHA, robots rules, or other access controls.

### Docker quick start

If Docker is installed, you can use Compose instead of installing Redis locally. Create `.env` only when missing, set a private `AGENT_API_KEY`, keep `AUTO_SUBMIT_ENABLED=false`, and run:

```bash
test -f .env || cp .env.example .env
docker compose up --build -d
curl http://127.0.0.1:3100/api/health
npm run smoke:test
```

To exercise the review-only queue workflow as well:

```bash
npm run smoke:test -- --workflow
```

This mode queues only eligible jobs returned by the active Nvoid public-web crawler with `autoSubmit: false`, then prints recent task states. A queued task is not proof that an application was submitted. Public aggregators that only supply a listing URL are not treated as direct application forms.

### Tune autonomous public-web crawling

No search API key or third-party job provider credential is required. Add or adjust these settings in the worker's existing `.env` without overwriting unrelated values, then restart the service:

```dotenv
JOB_SEARCH_SOURCE_TIMEOUT_MS=300000
NVOID_WEB_SEARCH_ENGINES=duckduckgo
NVOID_WEB_SEARCH_MAX_QUERIES=58
NVOID_WEB_SEARCH_PAGES_PER_QUERY=2
NVOID_WEB_SEARCH_MAX_REQUESTS=180
NVOID_WEB_SEARCH_CONCURRENCY=5
NVOID_WEB_CRAWL_MAX_PAGES=600
NVOID_WEB_CRAWL_CONCURRENCY=8
NVOID_WEB_RENDER_FALLBACK=true
MAX_SEARCH_RESULTS=1000
```

The deep-search mode expands equivalent titles and location aliases, runs up to 58 bounded query variants across the configured public search pages, explicitly targets 48 popular job-board and employer-career domains before secondary title expansions, follows relevant career-page links, crawls up to the configured page budget (600 pages by default in deep mode), and returns up to 1,000 distinct matches. Actual counts depend on what the public search pages reveal and which destination pages allow crawling. Raising a limit does not create additional listings that are not publicly discoverable.

Each entry in `searchReport[0].pageReports` contains the discovered URL, search query, HTTP status, crawl status, extraction method, extracted fields, missing fields, failure reason, and crawl duration. `searchReport[0].crawlStatusCounts` provides the aggregate breakdown. A matched page's application status is marked unverified unless the page itself provides reliable closed/expired evidence.

### Run the automated checks

```bash
npm run lint:types
npm test -- --coverage
npm run build
```

### Job discovery does not require board integrations

The job-search configuration in this branch intentionally contains one local stdio MCP: `public-web-crawler`. It searches public web result pages and reads publicly accessible job pages on popular boards, employer career sites, and public ATS-hosted listings. No board-specific API credentials or scraper service tokens are required. Sites that disallow crawling, require authentication, or serve CAPTCHA pages are reported as unavailable rather than bypassed.

Remote MCP endpoints and additional MCP connectors are not accepted by this worker.

## Runtime connector policy

The runtime configuration is fixed to one Nvoid-owned local crawler process. Do not add HTTP, SSE, job-board API or remote MCP entries. The loader ignores any legacy `MCP_SERVERS_CONFIG` environment variable and rejects any entry other than the fixed local crawler command.

The worker fetches public HTML pages from the web and original job/career pages directly. It does not use job-provider APIs, API credentials, paid scraping actors or external MCP job connectors.

## API endpoints

### Health

`GET /api/health`

### MCP status and catalog

- `GET /api/mcp/servers`
- `GET /api/mcp/tools`
- `GET /api/mcp/:serverId/tools`
- `POST /api/mcp/:serverId/tools/:toolName/call`

Example call body:

```json
{
  "arguments": {
    "query": "Java developer",
    "location": "India"
  }
}
```

### Search jobs only

`POST /api/jobs/search`

```json
{
  "profile": {
    "userId": "user-123",
    "jobTitle": "Java Backend Developer",
    "location": "India",
    "countries": ["India", "Germany"],
    "skills": ["Java", "Spring Boot", "PostgreSQL", "Redis"],
    "experienceYears": 4,
    "salaryMin": 1200000,
    "salaryCurrency": "INR",
    "employmentTypes": ["full-time"]
  },
  "limit": 100,
  "syncToBackend": true
}
```

The `limit` is the final distinct result count, capped by `MAX_SEARCH_RESULTS`. The default testing configuration runs only the internal public-web crawler. The result's `searchReport` contains the crawl-level and per-URL diagnostics.

### Run the complete workflow: search, rank, queue

`POST /api/agent/run`

```json
{
  "userId": "user-123",
  "profile": {
    "jobTitle": "Java Backend Developer",
    "location": "India",
    "countries": ["India", "Germany"],
    "skills": ["Java", "Spring Boot", "PostgreSQL", "Redis"],
    "experienceYears": 4,
    "salaryMin": 1200000,
    "salaryCurrency": "INR",
    "employmentTypes": ["full-time"],
    "email": "candidate@example.com",
    "resumePath": "candidate-123.pdf"
  },
  "searchLimit": 100,
  "applyLimit": 50,
  "minMatchScore": 65,
  "autoSubmit": false,
  "syncToBackend": true
}
```

This uses the built-in Nvoid public-web crawler to discover and read job pages, normalizes and deduplicates the extracted listings, ranks them locally with deterministic matching, selects jobs at or above `minMatchScore`, and queues up to `applyLimit` eligible jobs. Set `autoSubmit: true` only when you deliberately want submission attempts. `AUTO_SUBMIT_ENABLED=true` is also required.

### Queue applications separately

`POST /api/applications/enqueue` takes `userId`, `profile`, a `jobs` array, and `autoSubmit`. Use this when the frontend/back end already owns a selected job batch.

### Track work

- `GET /api/applications/tasks?limit=50`
- `GET /api/applications/tasks/:taskId`

States include queue states such as `waiting`, `active`, `completed`, `failed`, `delayed`, and the result statuses `APPLIED`, `FAILED`, `NEEDS_USER_ACTION`, and `SKIPPED`. A task is only marked `APPLIED` when a connector result or the browser page provides a recognizable success signal. If the submit action may have happened but confirmation is unclear, the result is `NEEDS_USER_ACTION`; do not retry without checking the target site.

### Authentication header

```http
x-agent-api-key: replace-with-a-long-random-secret
```

Do not place `AGENT_API_KEY` in browser-side JavaScript. Call these worker APIs from your Spring Boot backend or another trusted server-side service.

## Automatic submission safety controls

Auto-submit is disabled unless **both** conditions are met:

1. `.env` contains `AUTO_SUBMIT_ENABLED=true` and the request has `"autoSubmit": true`.
2. Browser submissions navigate to an approved host listed in `ALLOWED_AUTO_APPLY_DOMAINS`, including after redirects.

Example:

```env
AUTO_SUBMIT_ENABLED=true
ALLOWED_AUTO_APPLY_DOMAINS=careers.company-a.com,jobs.company-b.com,boards.greenhouse.io
```

Only list domains where browser automation and the user's authorization permit it. Platform terms and technical permissions still apply.

Browser requests to local/private/reserved addresses are blocked to reduce server-side request forgery exposure. The worker does not solve CAPTCHA, bypass access controls, rotate IPs to evade restrictions, invent candidate qualifications, or submit passwords. Login-required pages, assessments, unsupported forms, and uncertain submission outcomes stop for manual action. Browser sessions are temporary; in review mode, a screenshot and original application URL are recorded, not a live remote browser session the user can continue interacting with.

## Resume files

For browser upload, `profile.resumePath` must refer to a file inside `RESUME_STORAGE_DIR`. The recommended setup is a private shared volume that your backend worker can populate and the agent worker can read. Do not accept arbitrary filesystem paths from an untrusted client. In the Docker setup, mount approved files to `./private-resumes` on the host. For signed resume URLs, implement an authenticated download step and store the file inside this directory before enqueueing.

## Optional AI features

Optional: set the following to enable cover-letter drafting through a local OpenAI-compatible model endpoint. The worker only enables model endpoints on localhost or a private network address. Hosted model endpoints are disabled:

```env
LLM_API_BASE_URL=http://127.0.0.1:11434/v1
LLM_API_KEY=your-api-key
LLM_MODEL=your-available-model-id
LLM_TIMEOUT_MS=30000
```

Job discovery and matching are always deterministic and local. When the local model is enabled, it is used only for optional cover-letter drafting; it is not sent candidate profile data to a hosted provider.

## Connect to your existing backend

Configure:

```env
BACKEND_API_BASE_URL=https://your-api-host
BACKEND_API_TOKEN=your-internal-backend-token
BACKEND_JOB_IMPORT_PATH=/your-existing/internal/job-import-route
BACKEND_APPLICATION_EVENT_PATH=/your-existing/internal/application-event-route
BACKEND_REQUEST_TIMEOUT_MS=15000
```

The default paths are examples, not claims about your existing Spring Boot routes. Change them to the routes already implemented by your backend, and adapt `BackendSyncService` payloads to that API's schema. Without `BACKEND_API_BASE_URL`, search and queueing still work, but the worker will not push records to the backend.

## Run with Docker Compose

1. Copy `.env.example` to `.env` and set a long `AGENT_API_KEY`.
2. Keep the built-in Nvoid public-web crawler as the only job discovery source.
3. Create `private-resumes/` and `artifacts/` directories.
4. Start it:

```bash
docker compose up --build -d
```

Docker Compose keeps the API bound to `127.0.0.1:3100`; place it behind your private network/reverse proxy and do not expose it publicly without appropriate access controls. Redis persistence uses a named Docker volume.

## Scaling

Run multiple replicas of this worker service against the same Redis instance and queue prefix. BullMQ distributes queued tasks among connected workers. A Redis-backed per-host lock prevents worker replicas from concurrently automating the same destination host. Set `APPLICATION_WORKER_CONCURRENCY` according to memory, browser overhead, the job sources' limits, and measured capacity. Increase slowly; do not run one browser per job without a concurrency budget. The worker uses a deterministic task ID per user/destination and does not automatically retry application tasks, to reduce accidental duplicate submissions after ambiguous failures.
