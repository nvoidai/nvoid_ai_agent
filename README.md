# Job Agent Worker

A NestJS service for global job discovery and application orchestration. It connects to configurable MCP servers, discovers job-search tools, normalizes and deduplicates results, optionally uses an LLM for job fit scoring and cover-letter drafting, and processes application work through a distributed BullMQ queue. Browser workflows use Playwright.

This is a separate worker service. Keep your existing Next.js frontend and Spring Boot API. The worker exposes internal endpoints protected by `x-agent-api-key` and can post job/application events back to the backend.

## Live source coverage and integration boundaries

The default runtime configuration enables seven live public job sources: Jobicy, Remote OK, Arbeitnow, Working Nomads, Himalayas, Remotive and We Work Remotely. These feeds/APIs are filtered by role family and location eligibility.

### Search-engine discovery and public-page crawling

The optional **Serper Google Search and Public Opportunity Crawler** expands one candidate search into Google-style dorks for role variants, city aliases, job boards, ATS platforms, company career pages, public-sector recruitment and relevant tender/procurement notices. It searches public indexed URLs across known and previously unknown domains, fetches a bounded number of public pages, extracts schema.org `JobPosting` JSON-LD where available, classifies non-job opportunities separately, and applies role/location relevance checks. It does not log into sites or bypass CAPTCHA/access controls.

Enable web discovery with `SERPER_API_KEY` in the worker `.env`; the source auto-enables on restart when the key is present. The crawler searches up to 48 query variants and 96 paginated requests, fetches up to 350 public result pages, and discovers Greenhouse, Lever and Ashby company-board slugs from indexed job URLs, career-page links and embedded iframe URLs. It then queries the corresponding public ATS posting endpoints directly (up to 20 discovered boards concurrently), retrieves published vacancies, and filters each result by role and location. Explicit `GREENHOUSE_BOARDS`, `LEVER_SITES` and `ASHBY_BOARDS` connector lists remain available for organisations whose boards are known in advance. These requests consume Serper credits. The result target is up to 1,000 records, not a guarantee: indexed coverage, source accessibility and relevance filtering determine the actual count. The search report includes indexed URLs, fetched pages, structured postings, discovered and fetched ATS boards, vacancies retrieved from ATS endpoints, opportunity categories and counts rejected by URL, role or location. When an LLM is configured, it may add a small set of same-role title variants for the web-search layer; every connected MCP job-search tool is still executed independently, so the LLM cannot silently omit a connected source. The LLM does not create or fabricate job records.

Exact city eligibility depends on indexed snippets and job-page metadata. Remote pages without location eligibility evidence are not considered eligible for a specific city.

### Optional popular job-board connectors

The worker also includes credentialed adapters for:

- **Naukri, LinkedIn Jobs, Indeed, Glassdoor** — through the third-party Apify actor `openclawai/job-board-scraper`.
- **Apna** — through the third-party Apify actor `automation-lab/apna-india-job-listings-scraper`.
- **Adzuna** and **Jooble** — via their respective search APIs when account credentials are configured.

These sources automatically enable after the relevant credentials are present in the worker's server-side `.env` and the process restarts. The Apify actors are third-party services, not official APIs for those boards, and may charge per job returned plus platform/proxy usage. They return public listings, not credentials, user profiles, or successful applications. Configure small result limits and respect applicable provider/site terms. Direct Naukri, Indeed, LinkedIn, Glassdoor and Apna MCP slots auto-enable when their matching `*_MCP_URL` and `*_MCP_TOKEN` values are present. The registry discovers a suitable search tool from the connected MCP tool catalogue and infers common query/location/limit arguments from its input schema. If a connector uses non-standard required arguments, configure its `jobSearch.arguments` explicitly.

The synthetic demo MCP source is disabled in `config/mcp-servers.json` and isolated in `config/mcp-servers.test.json` for CI. MCP servers connected in ChatGPT or another desktop host are not automatically available to this worker; configure their actual MCP endpoint and credentials here.

## General-purpose live MCP research

Nvoid also exposes a separate natural-language research workflow. It is not restricted to job listings or candidate profiles.

- `GET /api/research/tools` returns the actual connected MCP servers and the tools that can safely be treated as read-only research operations, including published MCP read-only/destructive annotations where supplied.
- `POST /api/research/run` accepts a research question, optional connected server IDs, a maximum record count (1–1,000), and a maximum tool-call count (1–40).
- When `LLM_API_KEY` and `LLM_MODEL` are configured, the query planner selects relevant tools across connected MCP servers and prepares arguments against each tool's published JSON input schema. Calls are checked again against the connected tool catalog and schema before execution.
- Without an LLM, Nvoid uses a schema-aware query/limit/location mapper and read-operation discovery as a fallback. It refuses to invent unknown required values such as account IDs or credentials.
- The public-web search connector expands plain-language queries into deterministic Google dorks (exact phrase, `intitle:`, `inurl:`, `filetype:pdf`, and job-specific `site:linkedin.com/jobs` / `site:naukri.com` variants), unless the user already supplied explicit dork operators. Pagination is distributed across variants so the earliest query does not consume the entire request budget. With an LLM enabled, the planner can add further query variants.
- Selected tools execute concurrently with a bounded worker pool. Actual MCP responses are parsed, normalized, deduplicated, capped, and returned with per-tool status, duration, result counts, connector coverage, warnings, and source attribution.
- The research route never automatically invokes tools identified as mutating or destructive. MCP tool annotations are honored, and mutation-style tool names are denied even when a server incorrectly marks them read-only. This is a safety default, not a substitute for reviewing the permissions granted to each MCP endpoint.

Example request:

```json
{
  "query": "Find companies hiring machine-learning engineers in Bengaluru and return the source records",
  "serverIds": ["my-company-data", "public-search"],
  "maxRecords": 250,
  "maxTools": 20
}
```

The response contains the exact query, planner mode, actual tool calls and their success/failure states, result records with connector/tool provenance, and a dynamic report calculated from returned data. It does not claim that an unconnected source was searched or that a requested record count was achieved when providers returned fewer records.

**Connector boundary:** MCP servers and OAuth connections inside ChatGPT or Claude are private to those host applications; they are not automatically exposed to a separate Nvoid process. To use the same platform from Nvoid, configure the actual MCP server endpoint and a Nvoid-authorized credential in `config/mcp-servers.json` and the worker's server-side environment. A connector that provides no endpoint or exportable authorization cannot be invoked by Nvoid.

## Features

- Built-in autonomous public-web job discovery through a single local stdio crawler; no external job-data API is required.
- Role and location query expansion, public job-page discovery, career-page link following, and bounded per-domain crawling.
- Structured extraction from schema.org JobPosting markup, public HTML, and optional Playwright-rendered pages.
- Per-URL crawl diagnostics with HTTP status, extraction method, fields found/missing, rejection reason, and source-page URL.
- Optional MCP client registry for separate, explicitly configured research or workflow tools.
- Normalized job records, deterministic matching, cross-source deduplication, and optional LLM-based reranking.
- One-call run workflow: search across MCPs, rank results, then enqueue the eligible top jobs.
- BullMQ queue backed by Redis, concurrency controls, retained task results, and deterministic IDs to reduce duplicate submissions per user.
- Playwright career-site workflow with form-field mapping, optional resume upload from a mounted private directory, screenshot artifacts, and CAPTCHA/login/assessment handoff.
- Optional authorized MCP application tools.
- Auto-submit off by default. Browser submission needs both an explicit task flag and an exact destination-domain allowlist.
- Backend job import and application status callbacks with configurable paths.
- Optional OpenAI-compatible chat-completions endpoint for fit reranking and cover letters. Without an LLM key, the worker uses deterministic scoring.
- API key protection, URL safety checks, no password collection, no CAPTCHA bypass, and no automatic retry after potentially uncertain submission.

## Requirements

- Node.js 22+
- Redis 7+
- No third-party job-data API, aggregator feed, or remote job-search MCP is required
- Chromium for Playwright (`npx playwright install chromium`)

## Local development

Use Node.js 22+, Redis 7+, and Chromium for browser workflows. The default config enables the seven public feed sources above. The search-engine crawler auto-enables when `SERPER_API_KEY` is present. Optional Adzuna, Jooble, and Apify sources activate automatically when their credentials are present. Do not set `MCP_SERVERS_CONFIG` to the CI-only test config when you expect live results. Keep `AUTO_SUBMIT_ENABLED=false` while testing.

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

The default and only job-search source is the built-in Nvoid public-web crawler. It plans role/location searches, discovers relevant public listing URLs, reads the public pages directly, extracts the fields actually present on each page, and records a diagnostic for every URL. It does not call job-board data APIs, aggregator feeds, paid scraper actors, Serper, Adzuna, Jooble, or JobSpy.

Run the worker and then:

```bash
npm run smoke:test
```

The smoke test uses the active worker configuration. The crawler reports search-engine pages that failed, job pages blocked by robots.txt, HTTP failures, irrelevant or expired listings, fields extracted, fields not published, and links to the original pages. It never fills missing salary, experience, company, or date values from guesses or search snippets.

The search pages used for URL discovery are ordinary public HTML pages, not provider APIs. Search engines and job sites may still rate-limit or block automated access. Nvoid reports those outcomes; it does not bypass login walls, CAPTCHA, robots rules, or other access controls.

Synthetic fixture data is available only when the worker is intentionally started with `MCP_SERVERS_CONFIG=./config/mcp-servers.test.json`.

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

This mode queues only eligible jobs from the selected sources with `autoSubmit: false`, then prints recent task states. A queued task is not proof that an application was submitted. Public aggregators that only supply a listing URL are not treated as direct application forms.

### Tune autonomous public-web crawling

No search API key or third-party job provider credential is required. Add or adjust these settings in the worker's existing `.env` without overwriting unrelated values, then restart the service:

```dotenv
JOB_SEARCH_SOURCE_TIMEOUT_MS=300000
NVOID_WEB_SEARCH_ENGINES=bing,duckduckgo,google
NVOID_WEB_SEARCH_MAX_QUERIES=40
NVOID_WEB_SEARCH_PAGES_PER_QUERY=2
NVOID_WEB_SEARCH_MAX_REQUESTS=180
NVOID_WEB_SEARCH_CONCURRENCY=5
NVOID_WEB_CRAWL_MAX_PAGES=600
NVOID_WEB_CRAWL_CONCURRENCY=8
NVOID_WEB_RENDER_FALLBACK=true
MAX_SEARCH_RESULTS=1000
```

The deep-search mode expands equivalent titles and location aliases, runs up to 40 bounded searches across the configured public search pages, covers major job boards and public ATS career pages, follows relevant career-page links, crawls up to the configured page budget (600 pages by default in deep mode), and returns up to 1,000 distinct matches. Actual counts depend on what the public search pages reveal and which destination pages allow crawling. Raising a limit does not create additional listings that are not publicly discoverable.

Each entry in `searchReport[0].pageReports` contains the discovered URL, search query, HTTP status, crawl status, extraction method, extracted fields, missing fields, failure reason, and crawl duration. `searchReport[0].crawlStatusCounts` provides the aggregate breakdown. A matched page's application status is marked unverified unless the page itself provides reliable closed/expired evidence.

### Run the automated checks

```bash
npm run lint:types
npm test -- --coverage
npm run build
```

### Job discovery does not require board integrations

The job-search configuration in this branch intentionally contains one local stdio MCP: `public-web-crawler`. It searches public web result pages and reads publicly accessible job pages on popular boards, employer career sites, and public ATS-hosted listings. No board-specific API credentials or scraper service tokens are required. Sites that disallow crawling, require authentication, or serve CAPTCHA pages are reported as unavailable rather than bypassed.

The optional general-purpose research MCP subsystem is separate from candidate job discovery. Do not add third-party job feeds or job-board APIs to `config/mcp-servers.json` if the goal is to keep job discovery crawler-only.

## Configure MCP servers

Edit `config/mcp-servers.json`. Supported transports:

### Remote HTTP MCP

```json
{
  "id": "my-job-source",
  "name": "My Job Source",
  "enabled": true,
  "transport": "http",
  "url": "https://your-mcp-host.example/mcp",
  "headers": {
    "Authorization": "Bearer ${MY_MCP_TOKEN}"
  },
  "jobSearch": {
    "tool": "search_jobs",
    "arguments": {
      "query": { "$profile": "jobTitle" },
      "location": { "$profile": "location" },
      "limit": { "$context": "limit" }
    }
  }
}
```

Put the real `MY_MCP_TOKEN` in `.env`. Do not commit `.env` or tokens. Restart the service after editing the config file.

### Local stdio MCP

```json
{
  "id": "local-jobs",
  "name": "Local Job MCP",
  "enabled": true,
  "transport": "stdio",
  "command": "node",
  "args": ["/absolute/path/to/mcp-server.js"],
  "env": {
    "UPSTREAM_API_TOKEN": "${UPSTREAM_API_TOKEN}"
  },
  "jobSearch": {
    "tool": "search_jobs",
    "arguments": {
      "query": { "$profile": "jobTitle" },
      "location": { "$profile": "location" }
    }
  }
}
```

Only configure stdio commands you trust: the worker will spawn the configured command as a child process. For isolation, it inherits only basic operating-system environment variables; secrets must be explicitly listed under that MCP server’s `env` section.

### Legacy SSE MCP

Set `"transport": "sse"`, `url` to the server's legacy SSE endpoint, and supply any required `headers`. Prefer Streamable HTTP for new integrations.

### Argument mapping

`jobSearch.arguments` maps the arguments expected by that connector's actual tool. Use these special objects:

- `{ "$profile": "jobTitle" }` - value from the candidate profile.
- `{ "$job": "sourceJobId" }` - value from the normalized job, mainly useful for application tools.
- `{ "$context": "limit" }` - requested search result limit.
- `"{{profile.skills}}"` - interpolated template value.

For an application-capable MCP, configure `jobApplication` with that server's actual submit tool and argument mapping. Example only:

```json
"jobApplication": {
  "tool": "submit_application",
  "arguments": {
    "jobId": { "$job": "sourceJobId" },
    "resumeUrl": { "$profile": "resumeUrl" },
    "email": { "$profile": "email" }
  }
}
```

Only configure `jobApplication` if the connector supports application submission and the user has authorized that action. The names above are illustrative; they are not assumed to exist on LinkedIn, Naukri, or any other platform.

The worker first uses explicit `jobSearch` mapping. If it is not present, it attempts to identify a likely job-search tool from the tool name/description and map common argument names using the published input schema. For production, explicitly configure each connector. Automatic discovery cannot safely guess every vendor's argument semantics.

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

This uses the configured Nvoid public-web crawler to discover and read job pages, normalizes and deduplicates the extracted listings, optionally reranks jobs with the LLM, selects jobs at or above `minMatchScore`, and queues up to `applyLimit` eligible jobs. Set `autoSubmit: true` only when you deliberately want submission attempts. `AUTO_SUBMIT_ENABLED=true` is also required.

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

Only list domains where your integration and the user's authorization permit automation. A configured MCP `jobApplication` tool is treated as an explicitly configured API integration, but still requires global auto-submit and per-task opt-in. Platform terms and technical permissions still apply.

Browser requests to local/private/reserved addresses are blocked to reduce server-side request forgery exposure. The worker does not solve CAPTCHA, bypass access controls, rotate IPs to evade restrictions, invent candidate qualifications, or submit passwords. Login-required pages, assessments, unsupported forms, and uncertain submission outcomes stop for manual action. Browser sessions are temporary; in review mode, a screenshot and original application URL are recorded, not a live remote browser session the user can continue interacting with.

## Resume files

For browser upload, `profile.resumePath` must refer to a file inside `RESUME_STORAGE_DIR`. The recommended setup is a private shared volume that your backend worker can populate and the agent worker can read. Do not accept arbitrary filesystem paths from an untrusted client. In the Docker setup, mount approved files to `./private-resumes` on the host. For signed resume URLs, implement an authenticated download step and store the file inside this directory before enqueueing.

## Optional AI features

Optional: set the following to enable AI reranking and cover-letter drafting through any OpenAI-compatible endpoint. This is not used for job discovery and is not required to crawl or extract jobs. A local model endpoint can be used instead of a hosted model:

```env
LLM_API_BASE_URL=http://127.0.0.1:11434/v1
LLM_API_KEY=your-api-key
LLM_MODEL=your-available-model-id
LLM_TIMEOUT_MS=30000
```

The service sends only job/profile fields needed for matching and cover-letter creation, not the candidate's email or phone for scoring. Without `LLM_API_KEY` and `LLM_MODEL`, deterministic matching is used. AI scores are blended with deterministic scores; they do not override deterministic hard checks for known salary-range or employment-type conflicts before application execution.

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
2. Configure at least one real MCP server and its actual tools.
3. Create `private-resumes/` and `artifacts/` directories.
4. Start it:

```bash
docker compose up --build -d
```

Docker Compose keeps the API bound to `127.0.0.1:3100`; place it behind your private network/reverse proxy and do not expose it publicly without appropriate access controls. Redis persistence uses a named Docker volume.

## Scaling

Run multiple replicas of this worker service against the same Redis instance and queue prefix. BullMQ distributes queued tasks among connected workers. A Redis-backed per-host lock prevents worker replicas from concurrently automating the same destination host. Set `APPLICATION_WORKER_CONCURRENCY` according to memory, browser overhead, the job sources' limits, and measured capacity. Increase slowly; do not run one browser per job without a concurrency budget. The worker uses a deterministic task ID per user/destination and does not automatically retry application tasks, to reduce accidental duplicate submissions after ambiguous failures.
