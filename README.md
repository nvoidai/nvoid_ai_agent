# nvoid-engine

The job engine for nvoidai.com. **It owns its data.** It crawls public company career pages itself, stores every job in its own
database, and answers "job title + city" searches from that index in milliseconds. No job-search API, no Serper, no Apify,
no keys, no accounts.

```
company list --crawl--> own job index (SQLite + full-text search) --search--> title + city results
                                  ^                                          |--> auto-apply (public + nvoidai.com jobs)
        nvoidai.com jobs (push) --+                                          |--> morning recommendation mail (your SMTP)
                                                                             '--> recruiter: rank applicants
```

## Why searches finally return the right jobs
- **A real index.** Crawling happens in the background (every 12 h). Searching never waits on the internet and never comes back empty because a site was slow.
- **City intelligence** (`src/geo.ts`): Delhi = New Delhi = South Delhi = Connaught Place...; Gurgaon/Noida/Ghaziabad rank as *nearby*; "Delhi NCR" matches all of them; Bangalore = Bengaluru; Bombay = Mumbai; 45 Indian cities with localities. Remote jobs rank below local ones.
- **Title intelligence** (`src/titles.ts`): developer = engineer = programmer = SDE; back-end = backend; "Java Developer" also finds "Backend Engineer (Java)" and "Software Engineer" whose description is Java. Senior/junior mismatches are down-ranked.
- Closed jobs disappear: a job that vanishes from the company's board is closed on the next crawl.

## Quick start
```bash
node -v                      # needs >= 22.13
npm install
npx playwright install --with-deps chromium     # only for auto-apply
cp .env.example .env         # change API_KEY
npm run seed -- seeds/companies.txt "Delhi"     # finds each company's public job board automatically
npm run crawl                # builds the index
npm run search -- "java developer" "delhi"
npm run stats
npm test                     # whole system against a local mock internet (about 1 minute)
```
Server: `npm run build && npm start` or `docker compose up -d --build`. It crawls on start and every `CRAWL_INTERVAL_HOURS`.

## Growing the index (this is what makes results richer)
The engine finds jobs at the companies it knows. More companies = more jobs.
- Add names to `seeds/companies.txt`, run `npm run seed`. Supported public boards: Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee.
- Any other company: `npm run add-company -- "Acme" "https://acme.com/careers"`. The generic crawler reads schema.org `JobPosting` data, follows job links and sitemap entries, and obeys `robots.txt`. If the page turns out to embed a hosted board, it switches to that board's API automatically.
- API: `POST /companies`, `POST /companies/seed`.

## nvoidai.com integration
| Need | How |
|---|---|
| Jobs posted by recruiters on your platform | `POST /internal/jobs {jobs:[{externalId,title,company,location,description,remote}]}` from your backend. They rank first (+8). `DELETE /internal/jobs/:externalId` when closed. |
| Apply to an internal job | engine calls `INTERNAL_APPLY_URL` with `{jobId, jobUrl, profile}`; your backend creates the application and tells the recruiter |
| Apply to a public company job | headless browser fills the form with the profile + resume (`src/apply/applier.ts`) |
| Status of applications | `GET /applications/:profileId` (internal + public only) |
| Morning mail | `emailRecommendations: true` in the profile. Sent through YOUR SMTP at `RECO_HOUR`; without SMTP it is written to `data/outbox/` |
| Recruiter shortlist | `POST /recruiter/rank {jobId | job, candidates:[{id,name,skills,experienceYears,city,currentTitle,experience:[...]}]}` returns candidates sorted with reasons |

## API (header `x-api-key`)
`GET /search?title=java developer&city=delhi&page=1&limit=20[&remote=false][&source=nvoidai][&experience=3]` |
`GET /stats` | `PUT /profile` | `POST /agent/auto {profileId,title?,city?}` | `GET /applications/:id` |
`POST /recommendations/send {profileId}` | `POST /crawl/run {force}` | `POST /recruiter/rank`

## Auto mode rules
Profile `autoApply: true` -> after every crawl the engine applies to the best matches (score >= `MIN_APPLY_SCORE`, max `MAX_APPLICATIONS_PER_RUN`, 30 s apart), never twice. It never invents answers: a required question that is not in the profile (`extra` holds notice period, CTC, links...) means the job is skipped and logged `needs manual`. Captcha and login pages are skipped and logged. Senior/junior mismatches and "needs N+ years" jobs are down-ranked.

## Honest limits
- **Naukri, LinkedIn, Apna, Indeed** show their jobs only behind their own logins/APIs. The engine does not scrape them, so it cannot list them and the bot never applies there. The morning mail therefore has two sections: nvoidai.com and company career pages. If you ever get a legal feed from such a platform, add it as one more source that calls `upsertJob()`.
- Coverage = the companies you list. 100 companies is a start; thousands is better. The seed list probes company names automatically, but a company that is not on a supported board needs its careers URL added once.
- Some forms add captchas or email codes; those are logged, not bypassed.
- Storage is SQLite (built into Node, zero setup, tested at 10,000 jobs in 60 ms). For several hundred thousand jobs, move `src/db.ts` to PostgreSQL full-text search; all other code talks only to the functions in that file.
