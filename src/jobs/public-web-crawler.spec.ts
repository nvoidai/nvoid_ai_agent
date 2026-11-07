const { spawnSync } = require('node:child_process');
const crawler = require('../../scripts/public-web-crawler-mcp-server.cjs') as {
  JOB_BOARD_SITES: string[];
  isPublicIp: (address: string) => boolean;
  SEARCH_ENGINES: Record<string, (query: string, page: number) => string>;
  resolveSearchEngines: (configured?: string) => string[];
  buildSearchQueries: (profile: Record<string, unknown>) => string[];
  matchesRole: (title: string, description: string, requested: string) => boolean;
  safeUrl: (url: string, base?: string) => URL | undefined;
  isJobUrl: (url: string, evidence?: string) => boolean;
  parseSearchHtml: (html: string, engineUrl: string, query: string) => Array<{ url: string; title: string; query: string }>;
  parsePage: (html: string, url: string) => { title: string; description: string; canonicalUrl: string; postings: Array<Record<string, unknown>>; links: Array<{ url: string; text: string }> };
  allowedByRobots: (path: string, robots: { rules: Array<{ type: string; path: string }> }) => boolean;
  locationMatch: (location: string, description: string, url: string, requested: string, remote: boolean) => boolean;
  extractExperience: (posting: Record<string, unknown>, text: string) => string;
};

describe('public IP address validation', () => {
  it.each(['8.8.8.8', '1.1.1.1', '142.250.72.14'])(
    'accepts globally routable IPv4 address %s',
    (address) => expect(crawler.isPublicIp(address)).toBe(true),
  );

  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.0.0.8',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
  ])('rejects private or reserved IPv4 address %s', (address) => {
    expect(crawler.isPublicIp(address)).toBe(false);
  });

  it.each(['2001:4860:4860::8888', '2606:4700:4700::1111'])(
    'accepts globally routable IPv6 address %s',
    (address) => expect(crawler.isPublicIp(address)).toBe(true),
  );

  it.each([
    '::',
    '::1',
    '::ffff:8.8.8.8',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2001:0::1',
    '2002::1',
  ])('rejects private, mapped or reserved IPv6 address %s', (address) => {
    expect(crawler.isPublicIp(address)).toBe(false);
  });
});

describe('DuckDuckGo search discovery configuration', () => {
  it('uses DuckDuckGo web results when no search engine is configured', () => {
    expect(crawler.resolveSearchEngines(undefined)).toEqual(['duckduckgo']);
  });

  it('falls back to DuckDuckGo when stale settings only name disabled engines', () => {
    expect(crawler.resolveSearchEngines('bing,google')).toEqual(['duckduckgo']);
  });

  it('never enables search engines outside the built-in public DuckDuckGo page', () => {
    expect(crawler.resolveSearchEngines('duckduckgo,bing,google')).toEqual(['duckduckgo']);
    expect(Object.keys(crawler.SEARCH_ENGINES)).toEqual(['duckduckgo']);
    expect(crawler.SEARCH_ENGINES.duckduckgo('Java Developer Bengaluru', 0))
      .toContain('&ia=web');
  });
});

describe('Nvoid autonomous public web crawler', () => {
  it('starts over stdio and advertises the public job search MCP tool', () => {
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'nvoid-test', version: '1.0.0' } },
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ];
    const processResult = spawnSync(process.execPath, ['scripts/public-web-crawler-mcp-server.cjs'], {
      input: messages.map((message) => JSON.stringify(message)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(processResult.status).toBe(0);
    const responses = processResult.stdout.trim().split('\n').map((line: string) => JSON.parse(line));
    expect(responses.find((response: Record<string, unknown>) => response.id === 1)?.result).toMatchObject({
      serverInfo: { name: 'nvoid-public-web-crawler', version: '2.0.0' },
    });
    expect(responses.find((response: Record<string, unknown>) => response.id === 2)?.result.tools)
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: 'search_public_jobs' })]));
  });

  it('expands public searches using the requested title, location and popular job destinations', () => {
    const queries = crawler.buildSearchQueries({
      query: 'Java Developer',
      location: 'Bengaluru, India',
      skills: ['Java', 'Spring Boot']
    });

    expect(queries.some((query) => query.includes('"Java Developer"'))).toBe(true);
    expect(queries.some((query) => query.includes('Bengaluru, India'))).toBe(true);
    expect(queries.some((query) => query.includes('site:naukri.com'))).toBe(true);
    expect(queries.some((query) => query.includes('site:linkedin.com/jobs'))).toBe(true);
    expect(queries.some((query) => query.includes('site:in.indeed.com'))).toBe(true);
    expect(queries.some((query) => query.includes('site:timesjobs.com'))).toBe(true);
    expect(queries.some((query) => query.includes('site:jobs.lever.co'))).toBe(true);
    expect(queries.some((query) => query.includes('site:jobs.ashbyhq.com'))).toBe(true);
  });

  it('targets major Indian, global and employer career boards before secondary title expansions', () => {
    const queries = crawler.buildSearchQueries({
      query: 'Java Developer',
      location: 'Bengaluru, India',
      titleVariants: ['Senior Java Developer', 'Backend Engineer', 'Java Application Developer', 'Software Engineer']
    });
    const siteQueries = queries.filter((query) => query.startsWith('site:'));
    const secondaryTitleIndex = queries.findIndex((query) => query.includes('"Senior Java Developer"'));
    expect(crawler.JOB_BOARD_SITES).toContain('naukri.com');
    expect(crawler.JOB_BOARD_SITES).toContain('in.indeed.com');
    expect(crawler.JOB_BOARD_SITES).toContain('timesjobs.com');
    expect(crawler.JOB_BOARD_SITES).toContain('jobs.lever.co');
    expect(crawler.JOB_BOARD_SITES).toContain('myworkdayjobs.com');
    expect(crawler.JOB_BOARD_SITES).toContain('remoteok.com');
    expect(siteQueries.length).toBeGreaterThanOrEqual(40);
    expect(secondaryTitleIndex).toBeGreaterThan(siteQueries.length);
  });

  it('does not invent software-developer title variants for non-software engineering roles', () => {
    const queries = crawler.buildSearchQueries({ query: 'Data Engineer', location: 'Bengaluru, India' });

    expect(queries.some((query) => query.includes('"Data Engineer"'))).toBe(true);
    expect(queries.some((query) => query.includes('"Data Developer"'))).toBe(false);
  });

  it('keeps occupation matching separate from unrelated developer roles', () => {
    expect(crawler.matchesRole('Senior Java Developer', 'Spring Boot microservices', 'Java Developer')).toBe(true);
    expect(crawler.matchesRole('Python Developer', 'Django and Flask', 'Java Developer')).toBe(false);
    expect(crawler.matchesRole('Senior DevOps Engineer', 'Kubernetes', 'Java Developer')).toBe(false);
  });

  it('accepts public career URLs and rejects generic pages and private destinations', () => {
    expect(crawler.isJobUrl('https://careers.example.com/jobs/java-developer-123')).toBe(true);
    expect(crawler.isJobUrl('https://jobs.lever.co/acme/123')).toBe(true);
    expect(crawler.isJobUrl('https://example.com/about')).toBe(false);
    expect(crawler.safeUrl('https://127.0.0.1/admin')).toBeUndefined();
    expect(crawler.safeUrl('http://192.168.1.10/')).toBeUndefined();
    expect(crawler.safeUrl('http://[::1]/')).toBeUndefined();
    expect(crawler.safeUrl('file:///etc/passwd')).toBeUndefined();
    expect(crawler.safeUrl('https://careers.example.com/jobs/1')?.hostname).toBe('careers.example.com');
  });

  it('requires location or explicit remote-eligibility evidence', () => {
    expect(crawler.locationMatch('New York, United States', '', '', 'Bengaluru, India', false)).toBe(false);
    expect(crawler.locationMatch('Remote · geographic eligibility not stated', 'Our office is in Bengaluru, India.', '', 'Bengaluru, India', true)).toBe(false);
    expect(crawler.locationMatch('Remote · geographic eligibility not stated', 'This remote role is available to candidates in India.', '', 'Bengaluru, India', true)).toBe(true);
    expect(crawler.locationMatch('Remote · worldwide', '', '', 'Bengaluru, India', true)).toBe(true);
  });

  it('extracts destination URLs from public search-page anchors', () => {
    const html = '<html><body><li class="b_algo"><h2><a href="https://careers.acme.example/jobs/java-engineer">Java Engineer - Acme</a></h2><p>Java role in Bengaluru</p></li></body></html>';
    const results = crawler.parseSearchHtml(html, 'https://www.bing.com/search?q=java', 'Java Developer Bengaluru');

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      url: 'https://careers.acme.example/jobs/java-engineer',
      title: 'Java Engineer - Acme',
      query: 'Java Developer Bengaluru'
    });
  });

  it('parses DuckDuckGo organic result links from its rendered root search page', () => {
    const html = '<html><body><div class="results"><div class="result results_links"><h2><a rel="nofollow" href="https://careers.acme.example/jobs/java-engineer" class="result__a">Java Engineer - Acme</a></h2><a class="result__snippet">Java role based in Bengaluru with Spring Boot experience.</a></div></div></body></html>';
    const results = crawler.parseSearchHtml(html, 'https://duckduckgo.com/?q=Java+Developer', 'Java Developer Bengaluru');

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      url: 'https://careers.acme.example/jobs/java-engineer',
      title: 'Java Engineer - Acme',
      query: 'Java Developer Bengaluru'
    });
  });

  it('resolves Bing public search redirect links to original job pages', () => {
    const target = 'https://careers.acme.example/jobs/java-developer';
    const encoded = Buffer.from(target).toString('base64url');
    const html = '<a href="https://www.bing.com/ck/a?u=a1' + encoded + '">Java Developer - Acme</a>';
    const results = crawler.parseSearchHtml(html, 'https://www.bing.com/search?q=java', 'Java Developer');

    expect(results).toHaveLength(1);
    expect(results[0].url).toBe(target);
  });

  it('extracts schema.org JobPosting content and canonical URLs from the employer page', () => {
    const html = '<html><head><title>Java Engineer - Acme</title><link rel="canonical" href="https://careers.acme.example/jobs/123"><meta name="description" content="Java role in Bengaluru"></head><body><h1>Java Engineer</h1><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Java Engineer","hiringOrganization":{"@type":"Organization","name":"Acme"},"jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Bengaluru","addressCountry":"India"}},"description":"Build Java services","datePosted":"2026-11-01","experienceRequirements":"3+ years of experience"}</script></body></html>';
    const page = crawler.parsePage(html, 'https://careers.acme.example/jobs/123');

    expect(page.title).toBe('Java Engineer');
    expect(page.canonicalUrl).toBe('https://careers.acme.example/jobs/123');
    expect(page.postings).toHaveLength(1);
    expect(page.postings[0]).toMatchObject({ title: 'Java Engineer', datePosted: '2026-11-01' });
    expect(crawler.extractExperience(page.postings[0], '')).toBe('3+ years of experience');
  });

  it('discovers individual posting links embedded in a career-page JobPosting graph', () => {
    const html = '<html><head><title>Open roles</title></head><body><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"JobPosting","title":"Java Developer","url":"https://careers.acme.example/jobs/java-1"},{"@type":"JobPosting","title":"Senior Java Engineer","url":{"@id":"https://careers.acme.example/jobs/java-2"}}]}</script></body></html>';
    const page = crawler.parsePage(html, 'https://careers.acme.example/careers');

    expect(page.links).toContainEqual({ url: 'https://careers.acme.example/jobs/java-1', text: 'Java Developer' });
    expect(page.links).toContainEqual({ url: 'https://careers.acme.example/jobs/java-2', text: 'Senior Java Engineer' });
  });

  it('honours the longest matching robots rule and explicit allow rules', () => {
    const robots = {
      rules: [
        { type: 'disallow', path: '/jobs/' },
        { type: 'allow', path: '/jobs/public/' }
      ]
    };

    expect(crawler.allowedByRobots('/jobs/public/123', robots)).toBe(true);
    expect(crawler.allowedByRobots('/jobs/private/123', robots)).toBe(false);
    expect(crawler.allowedByRobots('/about', robots)).toBe(true);
  });

  it('uses a public search-results page permitted by DuckDuckGo robots rules', () => {
    const queryUrl = crawler.SEARCH_ENGINES.duckduckgo('Java Developer Bengaluru jobs', 0);
    const robots = {
      rules: [
        { type: 'disallow', path: '/html' },
        { type: 'disallow', path: '/*?' },
        { type: 'allow', path: '/?*' }
      ]
    };
    const queryPath = new URL(queryUrl).pathname + new URL(queryUrl).search;

    expect(queryUrl).toContain('https://duckduckgo.com/?q=');
    expect(queryUrl).not.toContain('/html');
    expect(crawler.allowedByRobots(queryPath, robots)).toBe(true);
    expect(crawler.allowedByRobots('/html/?q=java', robots)).toBe(false);
    expect(crawler.SEARCH_ENGINES).not.toHaveProperty('bing');
    expect(crawler.SEARCH_ENGINES).not.toHaveProperty('google');
  });

  it('does not manufacture compensation or experience values when the posting omits them', () => {
    expect(crawler.extractExperience({}, 'Build scalable Java services for customers')).toBe('');
  });
});

export {};
