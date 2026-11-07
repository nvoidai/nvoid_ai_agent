const baseUrl = (process.env.NVOID_AGENT_URL || 'http://127.0.0.1:3101').replace(/\/+$/, '');
const apiKey = process.env.AGENT_API_KEY;

if (!apiKey) {
  console.error('AGENT_API_KEY is required for the live crawler smoke test.');
  process.exit(1);
}

const profile = {
  userId: 'nvoid-live-crawler-smoke',
  jobTitle: 'Java Developer',
  location: 'Bengaluru, India',
  countries: ['India'],
  skills: ['Java', 'Spring Boot'],
  keywords: ['backend', 'Java'],
  experienceYears: 0,
  employmentTypes: ['full-time'],
  remote: false
};

try {
  const response = await fetch(baseUrl + '/api/jobs/search', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agent-api-key': apiKey
    },
    body: JSON.stringify({ profile, limit: 25, syncToBackend: false }),
    signal: AbortSignal.timeout(330_000)
  });
  const raw = await response.text();
  let result;
  try {
    result = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error('Agent returned invalid JSON: ' + raw.slice(0, 500));
  }
  if (!response.ok) throw new Error('Agent returned HTTP ' + response.status + ': ' + JSON.stringify(result).slice(0, 2000));

  const sources = Array.isArray(result.sources) ? result.sources : [];
  if (sources.length !== 1 || sources[0].serverId !== 'public-web-crawler') {
    throw new Error('Job discovery must execute only the built-in Nvoid public-web crawler. Sources: ' + JSON.stringify(sources.map((source) => source.serverId)));
  }
  const source = sources[0];
  if (source.connectionStatus !== 'searched') {
    throw new Error('The internal crawler did not execute: ' + (source.error || source.skipReason || source.connectionStatus));
  }

  const report = source.report;
  if (!report || report.provider !== 'Nvoid autonomous public-web crawler') {
    throw new Error('The agent did not return the built-in crawler execution report.');
  }
  if (!Array.isArray(report.searchEnginesUsed) || !report.searchEnginesUsed.includes('duckduckgo')) {
    throw new Error('The report does not show the robots-permitted public HTML discovery engine.');
  }
  if (report.searchPagesFetched < 1) {
    throw new Error('No public search-result HTML page could be read. Search failures: ' + (report.searchRequestsFailed ?? 'unknown') + '. Failure details: ' + JSON.stringify(report.searchFailureDetails ?? []).slice(0, 6000));
  }
  if (report.crawlPagesAttempted < 1) {
    throw new Error('The search page returned no candidate job pages to crawl. Raw results: ' + (report.rawSearchResults ?? 0) + '. Search-page diagnostics: ' + JSON.stringify(report.searchPageDiagnostics ?? []).slice(0, 8000));
  }

  const jobs = Array.isArray(result.jobs) ? result.jobs : [];
  const validJobs = jobs.filter((job) => (
    typeof job.title === 'string'
    && typeof job.location === 'string'
    && typeof job.jobUrl === 'string'
    && /^https?:\/\//i.test(job.jobUrl)
  ));
  if (validJobs.length < 1) {
    throw new Error('The crawler reached public pages but returned no complete real job records. Crawl status counts: ' + JSON.stringify(report.crawlStatusCounts || {}));
  }

  console.log(JSON.stringify({
    status: 'passed',
    searchSource: source.serverId,
    searchEnginesUsed: report.searchEnginesUsed,
    publicJobSitesTargeted: report.jobBoardSitesTargeted?.length ?? 0,
    searchPagesFetched: report.searchPagesFetched,
    rawSearchResults: report.rawSearchResults,
    uniqueCandidateUrls: report.uniqueCandidateUrls,
    crawlPagesAttempted: report.crawlPagesAttempted,
    crawlPagesMatched: report.crawlPagesMatched,
    returnedJobs: validJobs.length,
    examples: validJobs.slice(0, 5).map((job) => ({
      title: job.title,
      company: job.company,
      location: job.location,
      source: job.source,
      jobUrl: job.jobUrl
    }))
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
