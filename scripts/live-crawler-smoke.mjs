const baseUrl = (process.env.NVOID_AGENT_URL || 'http://127.0.0.1:3101').replace(/\/+$/, '');
const apiKey = process.env.AGENT_API_KEY;

if (!apiKey) {
  console.error('AGENT_API_KEY is required for the live crawler smoke test.');
  process.exit(1);
}

const profile = {
  userId: 'nvoid-live-mcp-smoke',
  jobTitle: 'Software Engineer',
  location: 'Worldwide',
  countries: [],
  skills: ['JavaScript', 'TypeScript', 'Java'],
  keywords: ['backend', 'software'],
  experienceYears: 0,
  employmentTypes: ['full-time'],
  remote: true
};

try {
  const response = await fetch(baseUrl + '/api/jobs/search', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agent-api-key': apiKey
    },
    body: JSON.stringify({ profile, limit: 80, syncToBackend: false }),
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
  const searchedSources = sources.filter((source) => source.connectionStatus === 'searched');
  if (searchedSources.length < 1) {
    throw new Error('No configured free MCP or Nvoid crawler completed a job search. Source diagnostics: ' + JSON.stringify(sources).slice(0, 10000));
  }

  const jobs = Array.isArray(result.jobs) ? result.jobs : [];
  const validJobs = jobs.filter((job) => (
    typeof job.title === 'string' && job.title.trim()
    && typeof job.location === 'string' && job.location.trim()
    && typeof job.source === 'string' && job.source.trim()
    && typeof job.jobUrl === 'string'
    && /^https?:\/\//i.test(job.jobUrl)
  ));
  if (validJobs.length < 1) {
    throw new Error('Search tools executed but returned zero complete real job records. Source counts: ' + JSON.stringify(sources.map((source) => ({ id: source.serverId, status: source.connectionStatus, found: source.found, error: source.error }))));
  }

  console.log(JSON.stringify({
    status: 'passed',
    connectedSources: sources.filter((source) => source.connectionStatus === 'searched').map((source) => ({ id: source.serverId, tool: source.tool, matched: source.found })),
    failedSources: sources.filter((source) => source.connectionStatus !== 'searched').map((source) => ({ id: source.serverId, status: source.connectionStatus, error: source.error || source.skipReason })),
    returnedJobs: validJobs.length,
    examples: validJobs.slice(0, 8).map((job) => ({
      title: job.title,
      company: job.company,
      location: job.location,
      salary: job.salary,
      experience: job.experience,
      noticePeriod: job.noticePeriod,
      employmentType: job.employmentType,
      availabilityStatus: job.availabilityStatus,
      isOpen: job.isOpen,
      source: job.source,
      sourceUrl: job.sourceUrl,
      jobUrl: job.jobUrl
    }))
  }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
