#!/usr/bin/env node
'use strict';

const readline = require('node:readline');
const { createHash } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { isIP } = require('node:net');

const USER_AGENT = 'NvoidAI-Crawler/1.0 (+https://nvoidai.com)';
const MAX_HTML_BYTES = 6 * 1024 * 1024;
const robotsCache = new Map();
const hostQueues = new Map();
const hostLastRequest = new Map();
let browserPromise;

function envInt(name, fallback, min, max) {
  const parsed = Number.parseInt(String(process.env[name] || ''), 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(Number(number)))
    .replace(/&#x([0-9a-f]+);/gi, (_, number) => String.fromCodePoint(parseInt(number, 16)));
}

function clean(value) {
  return decodeEntities(String(value || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ').replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function norm(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function family(value) {
  const text = norm(value);
  const groups = [
    ['software', /\b(software|backend|back end|frontend|front end|full stack|fullstack|web developer|mobile developer|ios developer|android developer|programmer)\b/],
    ['devops', /\b(devops|site reliability|sre|platform engineer|cloud engineer|infrastructure engineer)\b/],
    ['data-science', /\b(data scientist|machine learning scientist|applied scientist)\b/],
    ['data-engineering', /\b(data engineer|analytics engineer)\b/],
    ['data-analytics', /\b(data analyst|business intelligence|bi analyst)\b/],
    ['ai-ml', /\b(machine learning|ml engineer|ai engineer|artificial intelligence|llm engineer)\b/],
    ['qa', /\b(qa|quality assurance|test automation|software tester|test engineer)\b/],
    ['product', /\b(product manager|product owner)\b/],
    ['project', /\b(project manager|program manager|scrum master)\b/],
    ['design', /\b(ux designer|ui designer|product designer|graphic designer)\b/],
    ['marketing', /\b(marketing|seo|content writer|copywriter|growth marketer|social media)\b/],
    ['sales', /\b(sales|account executive|business development)\b/],
    ['hr', /\b(recruiter|talent acquisition|human resources|hr manager)\b/],
    ['finance', /\b(accountant|accounting|financial analyst|finance manager)\b/],
    ['legal', /\b(legal counsel|lawyer|paralegal)\b/],
    ['support', /\b(customer support|customer service|technical support|help desk)\b/]
  ];
  return groups.find((entry) => entry[1].test(text))?.[0];
}

const STOP_WORDS = new Set([
  'the','and','for','with','senior','junior','staff','principal','lead','head','director',
  'manager','associate','mid','level','remote','full','time','developer','engineer','software',
  'programmer','web','specialist','analyst','scientist','consultant','professional','executive',
  'jobs','job','career','careers','hiring','position','opening','openings','vacancy','vacancies'
]);

function matchesRole(title, description, requested) {
  const titleText = norm(title);
  const evidence = norm(description);
  const query = norm(requested);
  if (!titleText || !query) return false;
  const requestedFamily = family(query);
  const titleFamily = family(titleText);
  if (requestedFamily && titleFamily && requestedFamily !== titleFamily) return false;
  const terms = [...new Set(query.split(' ').filter((term) => term.length > 1 && !STOP_WORDS.has(term)))];
  if (!terms.length) return Boolean(requestedFamily && titleFamily === requestedFamily);
  const aliases = { backend: ['back end'], frontend: ['front end'], react: ['reactjs','react.js'], javascript: ['js'], typescript: ['ts'], qa: ['quality assurance'] };
  const hits = terms.filter((term) => titleText.includes(term) || evidence.includes(term)
    || (aliases[term] || []).some((alias) => titleText.includes(alias) || evidence.includes(alias)));
  return hits.length >= (terms.length > 2 ? Math.ceil(terms.length * 0.6) : terms.length);
}

const COUNTRY_ALIASES = [
  ['India',['india','bengaluru','bangalore','delhi','new delhi','noida','greater noida','gurugram','gurgaon','ghaziabad','faridabad','mumbai','navi mumbai','thane','hyderabad','chennai','pune','kolkata','ahmedabad','jaipur','lucknow','indore','kochi','cochin','surat','vadodara','chandigarh','mohali','bhopal','nagpur','visakhapatnam','vizag','thiruvananthapuram','trivandrum','coimbatore','mysuru','mysore','mangalore','patna','ranchi','guwahati','dehradun','agra','nashik','raipur','amritsar','jodhpur','kanpur','varanasi','jabalpur','jamshedpur']],
  ['United States',['united states','usa','new york','san francisco','california','texas','seattle','chicago','boston','austin']],
  ['United Kingdom',['united kingdom','uk','great britain','london','manchester','england','scotland','wales']],
  ['Canada',['canada','toronto','vancouver','montreal','calgary','ottawa']],
  ['Australia',['australia','sydney','melbourne','brisbane','perth']],
  ['Germany',['germany','berlin','munich','frankfurt','hamburg']],
  ['Singapore',['singapore']],['Pakistan',['pakistan','karachi','lahore','islamabad']],
  ['United Arab Emirates',['united arab emirates','uae','dubai','abu dhabi']],
  ['France',['france','paris','lyon']],['Netherlands',['netherlands','amsterdam','rotterdam']],
  ['Ireland',['ireland','dublin']],['Japan',['japan','tokyo','osaka']],['New Zealand',['new zealand','auckland','wellington']]
];

function country(value) {
  const text = norm(value);
  return COUNTRY_ALIASES.find((entry) => entry[1].some((name) => text.includes(norm(name))))?.[0];
}

function locationMatch(location, description, url, requested, remote) {
  const target = String(requested || '').trim();
  if (/^(worldwide|global|anywhere|all locations|all countries)$/i.test(target)) return true;
  const targetText = norm(target);
  const locationText = norm(location);
  if (targetText && locationText.includes(targetText)) return true;

  const wantedCountry = country(target);
  const locationCountry = country(locationText);
  const cities = [
    ['bengaluru',['bengaluru','bangalore']],
    ['delhi',['delhi','new delhi','noida','greater noida','gurugram','gurgaon','ghaziabad','faridabad']],
    ['mumbai',['mumbai','bombay','navi mumbai','thane']],
    ['hyderabad',['hyderabad']],
    ['chennai',['chennai','madras']],
    ['pune',['pune']],
    ['kolkata',['kolkata','calcutta']],
    ['ahmedabad',['ahmedabad']],
    ['jaipur',['jaipur']],
    ['lucknow',['lucknow']],
    ['indore',['indore']],
    ['kochi',['kochi','cochin']],
    ['surat',['surat']],
    ['chandigarh',['chandigarh','mohali']],
    ['bhopal',['bhopal']],
    ['nagpur',['nagpur']],
    ['visakhapatnam',['visakhapatnam','vizag']],
    ['thiruvananthapuram',['thiruvananthapuram','trivandrum']],
    ['coimbatore',['coimbatore']],
    ['mysuru',['mysuru','mysore']],
    ['mangalore',['mangalore']],
    ['new york',['new york']],
    ['san francisco',['san francisco']],
    ['london',['london']],
    ['toronto',['toronto']],
    ['sydney',['sydney']],
    ['dubai',['dubai']]
  ];
  const requestedCity = cities.find((entry) => entry[1].some((alias) => targetText.includes(alias)));
  const listedCity = cities.find((entry) => entry[1].some((alias) => locationText.includes(alias)));
  if (requestedCity && listedCity) return requestedCity[0] === listedCity[0];
  if (!requestedCity && wantedCountry && locationCountry) return wantedCountry === locationCountry;
  if (requestedCity && locationCountry && wantedCountry) {
    if (locationCountry !== wantedCountry) return false;
    if (remote) return true;
  }
  if (wantedCountry && locationCountry && locationCountry !== wantedCountry) return false;

  const descriptionText = norm((String(location || '') + ' ' + String(description || '')).slice(0, 14000));
  const countryPlaces = wantedCountry ? (COUNTRY_ALIASES.find((entry) => entry[0] === wantedCountry)?.[1] || []) : [];
  const places = [...new Set([...(requestedCity ? requestedCity[1] : []), ...countryPlaces])];
  const explicitContext = [
    'based in','based out of','located in','residing in','resident in','remote in','remote from',
    'work from','must be in','must be located in','must be based in','must reside in','eligible in',
    'available in','available from','available to candidates in','open to candidates in',
    'candidates in','residents of','hiring in','position is restricted to'
  ];
  const contextualMatch = places.some((place) => {
    const normalizedPlace = norm(place);
    const escaped = normalizedPlace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\s+/g, '\\s+');
    return explicitContext.some((context) => new RegExp('\\b' + context + '\\s+' + escaped + '\\b').test(descriptionText))
      || new RegExp('\\b' + escaped + '\\s+(?:based|located|eligible|only|remote)\\b').test(descriptionText);
  });
  if (contextualMatch) return true;
  if (remote && /\b(worldwide|work from anywhere|remote worldwide|any location|all countries)\b/.test(descriptionText)) return true;
  return false;
}
function isPublicIp(address) {
  const value = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(value);
  if (version === 4) {
    const octets = value.split('.').map(Number);
    if (octets.length !== 4 || octets.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) return false;
    const [first, second, third] = octets;
    if (
      first === 0
      || first === 10
      || first === 127
      || (first === 100 && second >= 64 && second <= 127)
      || (first === 169 && second === 254)
      || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 0 && third === 0)
      || (first === 192 && second === 0 && third === 2)
      || (first === 192 && second === 88 && third === 99)
      || (first === 192 && second === 168)
      || (first === 198 && (second === 18 || second === 19))
      || (first === 198 && second === 51 && third === 100)
      || (first === 203 && second === 0 && third === 113)
      || first >= 224
    ) return false;
    return true;
  }

  if (version === 6) {
    if (value.includes('%') || value.startsWith('::ffff:')) return false;
    const segments = value.split(':').filter(Boolean);
    const first = Number.parseInt(segments[0] || '0', 16);
    const second = Number.parseInt(segments[1] || '0', 16);
    if (first < 0x2000 || first > 0x3fff) return false;
    if (first === 0x2001 && second <= 0x01ff) return false;
    if (first === 0x2001 && second === 0x0db8) return false;
    if (first === 0x2002) return false;
    return true;
  }

  return false;
}

function safeUrl(raw, base) {
  try {
    const url = base ? new URL(raw, base) : new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return undefined;
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.test') || host.endsWith('.invalid')) return undefined;
    if (url.port && !['80','443'].includes(url.port)) return undefined;
    const version = isIP(host);
    if (version && !isPublicIp(host)) return undefined;
    url.hash = '';
    return url;
  } catch {
    return undefined;
  }
}

async function assertPublicHost(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (!isPublicIp(host)) throw new Error('The target IP address is private or reserved.');
    return true;
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length) throw new Error('The host did not resolve to a public IP address.');
  for (const item of addresses) {
    if (!isPublicIp(item.address)) throw new Error('The host resolves to a private or reserved IP address.');
  }
  return true;
}

function isJobUrl(raw, evidence) {
  const url = safeUrl(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  const path = (url.pathname + url.search).toLowerCase();
  if (/^\/(?:blog|blogs|news|article|articles|search|about|privacy|terms|events|press)(?:\/|$)/i.test(url.pathname)) return false;
  const pathSignal = /(?:^|[\/_-])(?:jobs?|job-listings?|job-openings?|careers?|career-opportunities|positions?|openings?|vacancies|recruitment|recruiting|employment|join-us|work-with-us|internships?|apprenticeships?|fellowships?)(?:[\/?._-]|$)/i.test(path);
  const domains = [
    'linkedin.com','naukri.com','indeed.com','indeed.co.in','foundit.in','apna.co','glassdoor.com','wellfound.com','cutshort.io',
    'instahyre.com','hirist.com','iimjobs.com','shine.com','workindia.in','internshala.com','freshersworld.com',
    'timesjobs.com','monster.com','monsterindia.com','dice.com','ziprecruiter.com','simplyhired.com','builtin.com','careerbuilder.com',
    'lever.co','greenhouse.io','ashbyhq.com','myworkdayjobs.com','smartrecruiters.com','workable.com','jobvite.com','icims.com',
    'successfactors.eu','oraclecloud.com','teamtailor.com','breezy.hr','recruitee.com','pinpoint.com','remoteok.com',
    'weworkremotely.com','remotive.com','himalayas.app','jobicy.com','arbeitnow.com','workingnomads.com','talent.com','jora.com'
  ];
  const knownBoard = domains.some((domain) => host === domain || host.endsWith('.' + domain)) && url.pathname.split('/').filter(Boolean).length >= 1;
  const textSignal = /\b(job|career|vacanc|recruit|hiring|opening|position|employment opportunity|internship|fellowship)\b/i.test(String(evidence || ''));
  return pathSignal || knownBoard || (textSignal && url.pathname.split('/').filter(Boolean).length >= 1);
}

function roleVariants(value) {
  const role = String(value || '').trim();
  const variants = [role];
  if (family(role) === 'software') {
    if (/\bdeveloper\b/i.test(role)) variants.push(role.replace(/\bdeveloper\b/gi, 'engineer'));
    if (/\bengineer\b/i.test(role)) variants.push(role.replace(/\bengineer\b/gi, 'developer'));
    if (/\bsoftware developer\b/i.test(role)) variants.push(role.replace(/\bsoftware developer\b/i, 'software engineer'));
    if (/\bsoftware engineer\b/i.test(role)) variants.push(role.replace(/\bsoftware engineer\b/i, 'software developer'));
  }
  return [...new Set(variants.map((item) => item.trim()).filter(Boolean))].slice(0, 4);
}

function locationVariants(value) {
  const location = String(value || '').trim();
  const normalized = norm(location);
  const variants = [location];
  const aliases = [
    [/\bbengaluru\b|\bbangalore\b/,'Bengaluru'],[/\bdelhi ncr\b|\bnew delhi\b|\bdelhi\b/,'Noida'],
    [/\bdelhi ncr\b|\bnew delhi\b|\bdelhi\b/,'Gurugram'],[/\bmumbai\b/,'Navi Mumbai'],
    [/\bmumbai\b/,'Thane'],[/\bgurugram\b|\bgurgaon\b/,'Gurugram'],[/\btoronto\b/,'Greater Toronto Area']
  ];
  for (const [pattern, alias] of aliases) if (pattern.test(normalized) && !normalized.includes(norm(alias))) variants.push(alias);
  return [...new Set(variants.filter(Boolean))].slice(0, 3);
}

const JOB_BOARD_SITES = [
  "linkedin.com/jobs",
  "naukri.com",
  "indeed.com",
  "in.indeed.com",
  "indeed.co.in",
  "foundit.in",
  "apna.co",
  "glassdoor.com",
  "wellfound.com/jobs",
  "cutshort.io",
  "instahyre.com",
  "hirist.com",
  "iimjobs.com",
  "shine.com",
  "timesjobs.com",
  "monsterindia.com",
  "monster.com",
  "internshala.com",
  "freshersworld.com",
  "workindia.in",
  "jobs.lever.co",
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "jobs.ashbyhq.com",
  "myworkdayjobs.com",
  "jobs.smartrecruiters.com",
  "jobs.workable.com",
  "jobs.jobvite.com",
  "jobs.icims.com",
  "jobs.teamtailor.com",
  "jobs.recruitee.com",
  "successfactors.eu",
  "oraclecloud.com",
  "careers.microsoft.com",
  "ziprecruiter.com",
  "simplyhired.com",
  "dice.com",
  "builtin.com",
  "careerbuilder.com",
  "remoteok.com",
  "weworkremotely.com",
  "remotive.com",
  "himalayas.app",
  "jobicy.com",
  "arbeitnow.com",
  "workingnomads.com",
  "talent.com",
  "jora.com"
];

function buildSearchQueries(profile) {
  const role = String(profile.query || profile.jobTitle || '').trim().slice(0, 140);
  const location = String(profile.location || (profile.countries || []).join(' ') || '').trim().slice(0, 100);
  const roles = [...new Set([...roleVariants(role), ...(profile.titleVariants || []).map((value) => String(value).trim()).filter(Boolean)])].slice(0, 6);
  const places = locationVariants(location);
  const place = /^(worldwide|global|anywhere|remote|all countries|all locations)$/i.test(location)
    ? 'remote OR worldwide' : places.map((item) => '"' + item + '"').join(' OR ');
  const queries = [];
  const add = (value) => { const item = String(value || '').replace(/\s+/g, ' ').trim(); if (item && !queries.includes(item)) queries.push(item); };
  const exactRole = roles[0] || role;
  add('"' + exactRole + '" ' + place + ' jobs');
  add('"' + exactRole + '" ' + place + ' careers OR openings OR vacancies');
  add('inurl:jobs "' + exactRole + '" ' + place);
  add('inurl:careers "' + exactRole + '" ' + place);
  for (const site of JOB_BOARD_SITES) add('site:' + site + ' "' + role + '" ' + place);
  for (const title of roles.slice(1, 4)) add('"' + title + '" ' + place + ' jobs');
  add('"' + role + '" ' + place + ' company careers apply now');
  add('"' + role + '" ' + place + ' hiring company job opening');
  add('"' + role + '" ' + place + ' job description apply');
  if (profile.remote === true) {
    add('"' + role + '" remote ' + place + ' work from home jobs');
    add('"' + role + '" remote work from anywhere careers');
  }
  const skills = [...new Set([...(profile.skills || []), ...(profile.keywords || [])].map(String).map((item) => item.trim()).filter(Boolean))].slice(0, 5);
  if (skills.length) add('"' + role + '" ' + skills.join(' ') + ' ' + place + ' careers');
  return queries.slice(0, envInt('NVOID_WEB_SEARCH_MAX_QUERIES', 58, 4, 64));
}

function decodeSearchUrl(raw, base) {
  const url = safeUrl(raw, base);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  if (host.includes('google.') && url.pathname === '/url') {
    const target = url.searchParams.get('q') || url.searchParams.get('url');
    return target ? safeUrl(target) : undefined;
  }
  if (host.includes('duckduckgo.com') && url.searchParams.has('uddg')) return safeUrl(url.searchParams.get('uddg'));
  if (host.includes('bing.') && url.pathname === '/ck/a') {
    const encoded = url.searchParams.get('u') || '';
    const payload = encoded.replace(/^a\d+/, '');
    if (payload) {
      try {
        const target = Buffer.from(payload, 'base64url').toString('utf8');
        if (/^https?:\/\//i.test(target)) return safeUrl(target);
      } catch {}
    }
  }
  return url;
}

function parseSearchHtml(html, engineUrl, query) {
  const results = [];
  const source = String(html || '');
  const pattern = /<a\b([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of source.matchAll(pattern)) {
    const url = decodeSearchUrl(decodeEntities(match[2]), engineUrl);
    if (!url) continue;
    const host = url.hostname.toLowerCase();
    if (/google\.|bing\.|duckduckgo\.|microsoft\.com|accounts\./.test(host)) continue;
    const title = clean(match[4]).slice(0, 280);
    if (!title || title.length < 4) continue;
    const start = Math.max(0, (match.index || 0) - 900);
    const end = Math.min(source.length, (match.index || 0) + match[0].length + 1300);
    const context = clean(source.slice(start, end)).slice(0, 1200);
    results.push({ url: url.href, title, description: context, query, engine: new URL(engineUrl).hostname });
    if (results.length >= 150) break;
  }
  return results.filter((item, index, all) => all.findIndex((candidate) => candidate.url === item.url) === index);
}

const SEARCH_ENGINES = {
  duckduckgo: (query, page) => 'https://duckduckgo.com/?q=' + encodeURIComponent(query) + '&t=h_&ia=web' + (page > 0 ? '&s=' + (page * 30) : '')
};

function resolveSearchEngines(configured) {
  const requested = String(configured || '').split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value in SEARCH_ENGINES);
  return [...new Set(requested.length ? requested : ['duckduckgo'])];
}

function pathMatchesRule(path, rule) {
  if (!rule) return false;
  const escaped = rule.split('*').map((part) => part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('.*');
  try { return new RegExp('^' + escaped, 'i').test(path); } catch { return false; }
}

async function loadRobots(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  const pending = (async () => {
    try {
      const response = await fetch(origin + '/robots.txt', {
        headers: { 'user-agent': USER_AGENT, accept: 'text/plain,*/*;q=0.5' },
        signal: AbortSignal.timeout(5000),
        redirect: 'manual'
      });
      if (response.status === 404 || response.status === 410) return { rules: [], crawlDelayMs: 0 };
      if (!response.ok) return { rules: [{ type: 'disallow', path: '/' }], crawlDelayMs: 0 };
      const text = (await response.text()).slice(0, 500000);
      const groups = [];
      let current = null;
      for (const line of text.split(/\r?\n/)) {
        const cleanLine = line.replace(/#.*$/, '').trim();
        const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(cleanLine);
        if (!match) continue;
        const key = match[1].toLowerCase();
        const value = match[2].trim();
        if (key === 'user-agent') {
          if (!current || current.hasRules) {
            current = { agents: [], rules: [], crawlDelayMs: 0, hasRules: false };
            groups.push(current);
          }
          current.agents.push(value.toLowerCase());
        } else if (current && (key === 'allow' || key === 'disallow') && value) {
          current.rules.push({ type: key, path: value });
          current.hasRules = true;
        } else if (current && key === 'crawl-delay' && Number.isFinite(Number(value))) {
          current.crawlDelayMs = Math.min(10000, Math.max(0, Number(value) * 1000));
        }
      }
      const matching = groups.filter((group) => group.agents.some((agent) => agent === 'nvoidai-crawler' || agent === '*'));
      const exact = matching.filter((group) => group.agents.includes('nvoidai-crawler'));
      const active = exact.length ? exact : matching;
      return { rules: active.flatMap((group) => group.rules), crawlDelayMs: Math.max(0, ...active.map((group) => group.crawlDelayMs)) };
    } catch {
      return { rules: [{ type: 'disallow', path: '/' }], crawlDelayMs: 0 };
    }
  })();
  robotsCache.set(origin, pending);
  const result = await pending;
  robotsCache.set(origin, result);
  return result;
}

function allowedByRobots(path, robots) {
  const applicable = robots.rules.filter((rule) => pathMatchesRule(path, rule.path));
  if (!applicable.length) return true;
  applicable.sort((a, b) => b.path.length - a.path.length || (a.type === 'allow' ? -1 : 1));
  return applicable[0].type === 'allow';
}

async function withHostSlot(host, minimumDelayMs, action) {
  const previous = hostQueues.get(host) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  hostQueues.set(host, previous.then(() => current));
  await previous;
  const wait = Math.max(0, minimumDelayMs - (Date.now() - (hostLastRequest.get(host) || 0)));
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  try { return await action(); }
  finally { hostLastRequest.set(host, Date.now()); release(); }
}

async function fetchHtml(rawUrl, options = {}) {
  let url = safeUrl(rawUrl);
  if (!url) return { ok: false, status: 0, error: 'Rejected unsafe URL.' };
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    try {
      await assertPublicHost(url);
      const robots = options.checkRobots === false ? { rules: [], crawlDelayMs: 0 } : await loadRobots(url.origin);
      if (!allowedByRobots(url.pathname + url.search, robots)) return { ok: false, status: 0, error: 'Blocked by robots.txt.', blockedByRobots: true, finalUrl: url.href };
      const result = await withHostSlot(url.hostname, Math.max(750, robots.crawlDelayMs || 0), async () => {
        const response = await fetch(url, {
          redirect: 'manual',
          headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.2', 'accept-language': 'en-US,en;q=0.9' },
          signal: AbortSignal.timeout(options.timeoutMs || 12000)
        });
        if ([301,302,303,307,308].includes(response.status)) return { redirect: response.headers.get('location'), status: response.status, finalUrl: url.href };
        if (!response.ok) return { ok: false, status: response.status, error: 'HTTP ' + response.status, finalUrl: url.href };
        const contentType = String(response.headers.get('content-type') || '').toLowerCase();
        if (contentType && !contentType.includes('html') && !contentType.includes('xhtml')) return { ok: false, status: response.status, error: 'Response is not HTML.', contentType, finalUrl: url.href };
        if (Number(response.headers.get('content-length') || 0) > MAX_HTML_BYTES) return { ok: false, status: response.status, error: 'Page exceeded the HTML size limit.', finalUrl: url.href };
        const html = await response.text();
        if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) return { ok: false, status: response.status, error: 'Page exceeded the HTML size limit.', finalUrl: url.href };
        return { ok: true, status: response.status, html, contentType, finalUrl: response.url || url.href };
      });
      if (result.redirect) {
        const target = safeUrl(result.redirect, url.href);
        if (!target) return { ok: false, status: result.status, error: 'Redirect target was rejected.', finalUrl: url.href };
        url = target;
        continue;
      }
      return result;
    } catch (error) {
      return { ok: false, status: 0, error: error instanceof Error ? error.message : String(error), finalUrl: url.href };
    }
  }
  return { ok: false, status: 0, error: 'Too many redirects.', finalUrl: url.href };
}

function walkJobPosting(value, output, depth) {
  if (!value || typeof value !== 'object' || depth > 12) return;
  if (Array.isArray(value)) { for (const item of value) walkJobPosting(item, output, depth + 1); return; }
  const type = Array.isArray(value['@type']) ? value['@type'].join(' ') : String(value['@type'] || '');
  if (/\bJobPosting\b/i.test(type)) output.push(value);
  for (const child of Object.values(value)) if (child && typeof child === 'object') walkJobPosting(child, output, depth + 1);
}

function extractMeta(html, name) {
  const expected = String(name || '').toLowerCase();
  for (const match of String(html || '').matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const key = tag.match(/\b(?:name|property)\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!key || !value) continue;
    if (String(key[1] ?? key[2] ?? '').toLowerCase() !== expected) continue;
    return clean(value[1] ?? value[2] ?? '');
  }
  return '';
}
function collectLocation(value) {
  if (!value) return '';
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(collectLocation).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    if (value.address) return collectLocation(value.address);
    return [value.name,value.streetAddress,value.addressLocality,value.addressRegion,value.postalCode,value.addressCountry,value.country].filter(Boolean).map(clean).join(', ');
  }
  return '';
}

function stringifySalary(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number') return clean(value);
  if (Array.isArray(value)) return value.map(stringifySalary).filter(Boolean).join(' - ');
  if (typeof value === 'object') {
    const currency = value.currency || value.currencyCode || '';
    const amount = value.value || value;
    if (typeof amount === 'object') {
      const min = amount.minValue ?? amount.value;
      const max = amount.maxValue ?? amount.value;
      const unit = amount.unitText || value.unitText || '';
      if (min !== undefined && max !== undefined && min !== max) return [currency,min + ' - ' + max,unit].filter(Boolean).join(' ');
      if (min !== undefined) return [currency,min,unit].filter(Boolean).join(' ');
    }
    return [currency,clean(amount),value.unitText || ''].filter(Boolean).join(' ');
  }
  return '';
}

function extractExperience(posting, text) {
  const explicit = posting.experienceRequirements;
  if (typeof explicit === 'string' && explicit.trim()) return clean(explicit).slice(0, 240);
  if (explicit && typeof explicit === 'object') {
    const value = clean(explicit.description || explicit.name || JSON.stringify(explicit));
    if (value) return value.slice(0, 240);
  }
  const patterns = [
    /\b\d{1,2}\s*(?:-|to)\s*\d{1,2}\s+years?(?:\s+of)?\s+experience\b/i,
    /\b\d{1,2}\s*\+\s+years?(?:\s+of)?\s+experience\b/i,
    /\bminimum\s+of\s+\d{1,2}\s+years?(?:\s+of)?\s+experience\b/i,
    /\b\d{1,2}\s+years?(?:\s+of)?\s+experience\b/i
  ];
  return patterns.map((pattern) => pattern.exec(text)?.[0]).find(Boolean) || '';
}

function parsePage(html, url) {
  const source = String(html || '');
  const titleMatch = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const canonicalMatch = source.match(/<link\b[^>]*rel=["'][^"']*canonical[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>/i)
    || source.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["'][^"']*canonical[^"']*["'][^>]*>/i);
  const canonical = canonicalMatch ? safeUrl(decodeEntities(canonicalMatch[1]), url) : safeUrl(url);
  const description = extractMeta(source, 'description') || extractMeta(source, 'og:description');
  const pageTitle = clean(h1Match?.[1] || '') || clean(titleMatch?.[1] || '');
  const siteName = extractMeta(source, 'og:site_name') || extractMeta(source, 'application-name');
  const visibleText = clean(source).slice(0, 45000);
  const postings = [];
  for (const match of source.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walkJobPosting(JSON.parse(String(match[1] || '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '')), postings, 0); } catch {}
  }
  const links = [];
  const anchors = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of source.matchAll(anchors)) {
    const target = safeUrl(decodeEntities(match[1]), url);
    const text = clean(match[2]).slice(0, 180);
    if (target && text && target.href !== url && links.length < 250) links.push({ url: target.href, text });
  }
  for (const match of source.matchAll(/<iframe\b[^>]*src=["']([^"']+)["'][^>]*>/gi)) {
    const target = safeUrl(decodeEntities(match[1]), url);
    if (target && target.href !== url && links.length < 250) links.push({ url: target.href, text: 'Embedded job listings' });
  }
  for (const posting of postings) {
    const rawUrl = posting.url;
    const targetValue = typeof rawUrl === 'string'
      ? rawUrl
      : rawUrl && typeof rawUrl === 'object'
        ? rawUrl.url || rawUrl.value || rawUrl['@id']
        : undefined;
    const target = targetValue ? safeUrl(String(targetValue), url) : undefined;
    const title = clean(posting.title || '');
    if (target && target.href !== url && title && links.length < 250) {
      links.push({ url: target.href, text: title });
    }
  }
  return {
    title: pageTitle, description, siteName, canonicalUrl: canonical?.href || url, visibleText, postings,
    links: links.filter((item, index, all) => all.findIndex((other) => other.url === item.url) === index)
  };
}

async function renderPage(url, includeDiagnostics = false) {
  const blockedRequests = [];
  const failedRequests = [];
  const responseFailures = [];
  try {
    const { chromium } = require('playwright');
    if (!browserPromise) browserPromise = chromium.launch({ headless: true, args: ['--no-sandbox','--disable-dev-shm-usage'] });
    const browser = await browserPromise;
    const context = await browser.newContext({ userAgent: USER_AGENT, javaScriptEnabled: true });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(14000);
    page.on('requestfailed', (request) => {
      const requested = safeUrl(request.url());
      if (requested) failedRequests.push({
        host: requested.hostname,
        path: requested.pathname,
        error: String(request.failure()?.errorText || 'Request failed').slice(0, 200)
      });
    });
    page.on('response', (response) => {
      const requested = safeUrl(response.url());
      if (requested && response.status() >= 400) responseFailures.push({
        host: requested.hostname,
        path: requested.pathname,
        status: response.status()
      });
    });
    await page.route('**/*', async (route) => {
      const requested = safeUrl(route.request().url());
      if (!requested) {
        blockedRequests.push({ reason: 'unsafe_url' });
        await route.abort();
        return;
      }
      try {
        await assertPublicHost(requested);
        const robots = await loadRobots(requested.origin);
        if (!allowedByRobots(requested.pathname + requested.search, robots)) {
          blockedRequests.push({ host: requested.hostname, path: requested.pathname, reason: 'robots_txt' });
          await route.abort();
          return;
        }
        await route.continue();
      } catch (error) {
        blockedRequests.push({
          host: requested.hostname,
          path: requested.pathname,
          reason: error instanceof Error ? error.message : String(error)
        });
        await route.abort();
      }
    });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 14000 });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      const html = await page.content();
      const bounded = Buffer.byteLength(html, 'utf8') <= MAX_HTML_BYTES ? html : undefined;
      if (!includeDiagnostics) return bounded;
      const bodyText = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
      return {
        html: bounded,
        pageTitle: await page.title().catch(() => ''),
        bodyPreview: clean(bodyText).slice(0, 700),
        blockedRequests: blockedRequests.slice(0, 30),
        failedRequests: failedRequests.slice(0, 30),
        responseFailures: responseFailures.slice(0, 30)
      };
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (error) {
    if (!includeDiagnostics) return undefined;
    return {
      html: undefined,
      pageTitle: '',
      bodyPreview: '',
      blockedRequests: blockedRequests.slice(0, 30),
      failedRequests: failedRequests.slice(0, 30),
      responseFailures: responseFailures.slice(0, 30),
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

function companyFromPage(page) {
  const schema = page.postings.find((item) => item.hiringOrganization);
  const company = clean(schema?.hiringOrganization?.name || page.siteName || '');
  return company && !/^(linkedin|naukri|indeed|glassdoor|foundit|apna|job search)$/i.test(company) ? company : '';
}


function extractPageLocation(text) {
  const source = clean(text);
  const patterns = [
    /\b(?:job location|work location|location|based in)\s*(?:is)?\s*[:\-]\s*([a-z0-9][a-z0-9 ,()./'-]{1,90}?)(?=\s+(?:employment type|job type|work mode|workplace|salary|compensation|experience|department|job description|about the role|responsibilities|qualifications)\b|[|;•]|$)/i,
    /\b(?:position|role|job)\s+(?:is\s+)?based\s+in\s+([a-z][a-z ,().'-]{1,65}?)(?=\s+(?:and|with|as|where|while|to join|on the|at our)\b|[|;•.]|$)/i
  ];
  for (const pattern of patterns) {
    const match = source.match(pattern);
    const value = clean(match?.[1]).replace(/[,.]+$/, '').slice(0, 100);
    if (value && !/^(remote|hybrid|onsite|on site|flexible)$/i.test(value)) return value;
  }
  return '';
}

function mapJob(posting, page, candidate, profile, httpStatus, extractionMethod) {
  const canonical = safeUrl(page.canonicalUrl) || safeUrl(candidate.url);
  if (!canonical) return undefined;
  const title = clean(posting?.title || page.title).slice(0, 240);
  const description = clean(posting?.description || page.description || page.visibleText).slice(0, 12000);
  const organization = clean(posting?.hiringOrganization?.name || companyFromPage(page)).slice(0, 180);
  const location = collectLocation(posting?.jobLocation)
    || clean(posting?.applicantLocationRequirements?.name || posting?.applicantLocationRequirements || '')
    || extractPageLocation(page.visibleText);
  const telecommute = /telecommute/i.test(String(posting?.jobLocationType || ''))
    || /\b(remote|telecommute|work from home|distributed team)\b/i.test((location + ' ' + description).slice(0, 6000));
  const locationText = location || (telecommute ? 'Remote · geographic eligibility not stated' : '');
  const postedAt = clean(posting?.datePosted || '');
  const validThrough = clean(posting?.validThrough || '');
  const employmentType = [].concat(posting?.employmentType || []).map(clean).filter(Boolean).join(', ');
  const salary = stringifySalary(posting?.baseSalary)
    || (description.match(/(?:salary|compensation|pay range)\s*[:\-]?\s*(?:₹|INR|USD|\$|€|£)?\s*[\d,]+(?:\s*[-–to]+\s*[\d,]+)?(?:\s*(?:per year|\/year|annually|per month|\/month))?/i)?.[0] || '');
  const experience = extractExperience(posting || {}, description);
  const closed = /\b(position|job|role|vacancy)\s+(?:is\s+)?(?:no longer available|has been filled|is closed|is no longer accepting applications)\b|\bthis job has expired\b|\bjob posting expired\b/i.test(page.visibleText);
  const expired = Boolean(validThrough && Number.isFinite(Date.parse(validThrough)) && Date.parse(validThrough) < Date.now());
  const sourceUrl = canonical.href;
  const sourceDomain = new URL(candidate.finalUrl || candidate.url).hostname.replace(/^www\./, '');
  const fields = {
    title: Boolean(title), company: Boolean(organization), location: Boolean(locationText), description: Boolean(description),
    salary: Boolean(salary), experience: Boolean(experience), postedAt: Boolean(postedAt),
    employmentType: Boolean(employmentType), applicationUrl: Boolean(candidate.applicationUrl || sourceUrl)
  };
  const fieldsExtracted = Object.keys(fields).filter((key) => fields[key]);
  const missingFields = Object.keys(fields).filter((key) => !fields[key]);
  const raw = {
    sourceDomain, sourceUrl, canonicalUrl: sourceUrl, extractionMethod, httpStatus,
    pageStatus: closed || expired ? 'closed_or_expired' : 'page_accessible',
    fieldsExtracted, missingFields, availabilityStatus: closed || expired ? 'closed_or_expired' : 'unverified',
    verifiedAt: new Date().toISOString(), validThrough: validThrough || undefined,
    schemaJobPosting: Boolean(posting), indexedTitle: candidate.title, indexedSnippet: candidate.description
  };
  if (!title || !matchesRole(title, description, profile.jobTitle)) return { rejected: 'not_matching_role', raw };
  if (!locationMatch(locationText, description, sourceUrl, profile.location, telecommute)) return { rejected: 'not_matching_location', raw };
  if (closed || expired) return { rejected: 'closed_or_expired', raw };
  return {
    id: createHash('sha256').update(sourceUrl.toLowerCase()).digest('hex').slice(0, 32),
    title, company: organization || undefined, location: locationText || undefined,
    country: country(locationText) || undefined,
    description: description || undefined, salary: salary || undefined,
    jobUrl: sourceUrl, applicationUrl: candidate.applicationUrl || sourceUrl,
    employmentType: employmentType || undefined, workMode: telecommute ? 'Remote' : undefined,
    postedAt: postedAt || undefined, experience: experience || undefined, source: sourceDomain, raw
  };
}

function applyUrlFromPage(page, baseUrl) {
  const match = page.links.find((item) => /\b(apply|apply now|submit application|application form)\b/i.test(item.text));
  return match ? safeUrl(match.url, baseUrl)?.href : undefined;
}

async function crawlCandidate(candidate, profile) {
  const report = {
    url: candidate.url, discoveredFrom: candidate.engine || 'linked career page', searchQuery: candidate.query,
    indexedTitle: candidate.title, status: 'pending', httpStatus: undefined, extractionMethod: 'none',
    fieldsExtracted: [], missingFields: ['title','company','location','description','salary','experience','postedAt'],
    reason: undefined, durationMs: 0
  };
  const started = Date.now();
  try {
    const response = await fetchHtml(candidate.url);
    report.httpStatus = response.status;
    if (!response.ok) {
      report.status = response.blockedByRobots ? 'blocked_by_robots' : 'fetch_failed';
      report.reason = response.error;
      return { report };
    }
    candidate.finalUrl = response.finalUrl;
    let page = parsePage(response.html, response.finalUrl);
    let method = page.postings.length ? 'schema.org JobPosting' : 'public HTML';
    if (page.visibleText.length < 400 || (!page.postings.length && page.title.length < 8)) {
      const rendered = await renderPage(response.finalUrl);
      if (rendered) {
        const renderedPage = parsePage(rendered, response.finalUrl);
        if (renderedPage.visibleText.length > page.visibleText.length || renderedPage.postings.length > page.postings.length) {
          page = renderedPage;
          method = page.postings.length ? 'rendered schema.org JobPosting' : 'rendered public HTML';
        }
      }
    }
    candidate.applicationUrl = applyUrlFromPage(page, response.finalUrl);
    const posting = page.postings.find((item) => matchesRole(item.title, item.description, profile.jobTitle)) || page.postings[0];
    const mapped = mapJob(posting, page, candidate, profile, response.status, method);
    if (mapped?.rejected) {
      report.status = mapped.rejected;
      report.reason = mapped.rejected === 'not_matching_role'
        ? 'Fetched page did not contain the requested occupation.'
        : mapped.rejected === 'not_matching_location'
          ? 'Fetched page did not establish the requested location or remote eligibility.'
          : 'Posting appears closed or expired.';
      report.extractionMethod = method;
      report.pageTitle = page.title;
      report.fieldsExtracted = mapped.raw.fieldsExtracted;
      report.missingFields = mapped.raw.missingFields;
      report.canonicalUrl = page.canonicalUrl;
      return { report };
    }
    if (!mapped) {
      report.status = 'not_a_job_page';
      report.reason = 'No reliable job title could be extracted from the page.';
      return { report };
    }
    report.status = 'matched';
    report.pageTitle = page.title;
    report.canonicalUrl = mapped.jobUrl;
    report.extractionMethod = method;
    report.fieldsExtracted = mapped.raw.fieldsExtracted;
    report.missingFields = mapped.raw.missingFields;
    report.availabilityStatus = mapped.raw.availabilityStatus;
    return { job: mapped, report, childLinks: page.links };
  } catch (error) {
    report.status = 'crawl_error';
    report.reason = error instanceof Error ? error.message : String(error);
    return { report };
  } finally {
    report.durationMs = Date.now() - started;
  }
}

async function concurrent(items, concurrency, action) {
  let cursor = 0;
  const output = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try { output[index] = await action(items[index], index); }
      catch (error) { output[index] = { error: error instanceof Error ? error.message : String(error) }; }
    }
  }));
  return output;
}

async function searchEngine(engine, query, page) {
  const url = SEARCH_ENGINES[engine](query, page);
  const response = await fetchHtml(url, { checkRobots: true, timeoutMs: 12000 });
  if (!response.ok) return { results: [], error: response.error, status: response.status, engine, query };

  let html = response.html;
  let results = parseSearchHtml(html, response.finalUrl, query);
  let rendered = false;
  let renderDiagnostics;
  if (!results.length) {
    const renderedPage = await renderPage(response.finalUrl, true);
    if (renderedPage?.html) {
      html = renderedPage.html;
      const renderedResults = parseSearchHtml(html, response.finalUrl, query);
      if (renderedResults.length) results = renderedResults;
      rendered = true;
      renderDiagnostics = {
        pageTitle: renderedPage.pageTitle,
        bodyPreview: renderedPage.bodyPreview,
        blockedRequests: renderedPage.blockedRequests,
        failedRequests: renderedPage.failedRequests,
        responseFailures: renderedPage.responseFailures
      };
    } else if (renderedPage) {
      renderDiagnostics = {
        pageTitle: renderedPage.pageTitle,
        bodyPreview: renderedPage.bodyPreview,
        blockedRequests: renderedPage.blockedRequests,
        failedRequests: renderedPage.failedRequests,
        responseFailures: renderedPage.responseFailures,
        error: renderedPage.error
      };
    }
  }

  return {
    results: results.map((item) => ({ ...item, engine })),
    status: response.status,
    engine,
    query,
    rendered,
    htmlBytes: Buffer.byteLength(html, 'utf8'),
    resultCount: results.length,
    resultSample: results.slice(0, 5).map((item) => ({ title: item.title, url: item.url })),
    pageTitle: renderDiagnostics?.pageTitle || parsePage(html, response.finalUrl).title || extractMeta(html, 'title'),
    responsePreview: renderDiagnostics?.bodyPreview || clean(html).slice(0, 500),
    renderDiagnostics
  };
}

async function discover(profile, requestedLimit, depth) {
  const started = Date.now();
  const queries = buildSearchQueries(profile);
  const engines = resolveSearchEngines(process.env.NVOID_WEB_SEARCH_ENGINES);
  const pagesPerQuery = depth === 'deep' ? envInt('NVOID_WEB_SEARCH_PAGES_PER_QUERY', 2, 1, 4) : 1;
  const tasks = [];
  for (let page = 0; page < pagesPerQuery; page += 1) for (const query of queries) for (const engine of engines) tasks.push({ query, engine, page });
  const planned = tasks.slice(0, envInt('NVOID_WEB_SEARCH_MAX_REQUESTS', 180, 4, 240));
  const searchResults = await concurrent(planned, envInt('NVOID_WEB_SEARCH_CONCURRENCY', 5, 1, 8),
    (task) => searchEngine(task.engine, task.query, task.page));
  const candidates = new Map();
  let failures = 0;
  let fetchedSearchPages = 0;
  let rawResults = 0;
  let rejectedNonJobUrlCount = 0;
  let rejectedRoleMismatchCount = 0;
  let duplicateCandidateCount = 0;
  const searchFailureDetails = [];
  const searchPageDiagnostics = [];
  for (const result of searchResults) {
    if (!result || result.error) {
      failures += 1;
      if (result) searchFailureDetails.push({
        engine: result.engine,
        query: result.query,
        status: result.status || 0,
        error: String(result.error || 'Unknown search request failure').slice(0, 500)
      });
      continue;
    }
    fetchedSearchPages += 1;
    rawResults += result.results.length;
    searchPageDiagnostics.push({
      engine: result.engine,
      query: result.query,
      status: result.status,
      rendered: Boolean(result.rendered),
      htmlBytes: result.htmlBytes,
      resultCount: result.resultCount ?? result.results.length,
      resultSample: result.resultSample || [],
      pageTitle: result.pageTitle || undefined,
      responsePreview: result.responsePreview || undefined,
      renderDiagnostics: result.renderDiagnostics,
      resultSamples: result.results.slice(0, 5).map((item) => ({
        title: item.title,
        url: item.url,
        description: String(item.description || '').slice(0, 280)
      }))
    });
    for (const item of result.results) {
      if (!isJobUrl(item.url, item.title + ' ' + item.description)) {
        rejectedNonJobUrlCount += 1;
        continue;
      }
      if (!matchesRole(item.title, item.description, profile.jobTitle)) {
        rejectedRoleMismatchCount += 1;
        continue;
      }
      if (!candidates.has(item.url)) candidates.set(item.url, item);
      else duplicateCandidateCount += 1;
    }
  }
  const discoveryMs = Date.now() - started;
  const maxPages = envInt('NVOID_WEB_CRAWL_MAX_PAGES', depth === 'deep' ? 600 : 180, 10, 1000);
  const firstWave = [...candidates.values()].slice(0, maxPages);
  const firstCrawls = await concurrent(firstWave, envInt('NVOID_WEB_CRAWL_CONCURRENCY', 8, 1, 16),
    (candidate) => crawlCandidate(candidate, profile));
  const jobs = new Map();
  const reports = [];
  const linked = new Map();
  for (const result of firstCrawls) {
    if (!result) continue;
    if (result.report) reports.push(result.report);
    if (result.job) jobs.set(result.job.jobUrl.toLowerCase().replace(/\/$/, ''), result.job);
    for (const link of result.childLinks || []) {
      if (!isJobUrl(link.url, link.text) || !matchesRole(link.text, '', profile.jobTitle)) continue;
      if (!candidates.has(link.url) && !linked.has(link.url)) {
        linked.set(link.url, { url: link.url, title: link.text, description: '', query: 'linked-from-crawled-career-page', engine: 'career-page-link' });
      }
    }
  }
  const secondWave = [...linked.values()].slice(0, Math.max(0, maxPages - firstWave.length));
  const secondCrawls = await concurrent(secondWave, envInt('NVOID_WEB_CRAWL_CONCURRENCY', 8, 1, 16),
    (candidate) => crawlCandidate(candidate, profile));
  for (const result of secondCrawls) {
    if (!result) continue;
    if (result.report) reports.push(result.report);
    if (result.job) jobs.set(result.job.jobUrl.toLowerCase().replace(/\/$/, ''), result.job);
  }
  const allJobs = [...jobs.values()];
  const outputJobs = allJobs.slice(0, requestedLimit);
  const statusCounts = reports.reduce((counts, report) => {
    counts[report.status] = (counts[report.status] || 0) + 1;
    return counts;
  }, {});
  return {
    jobs: outputJobs,
    report: {
      provider: 'Nvoid autonomous public-web crawler',
      mode: 'Public search-page discovery followed by direct public job-page crawling; no third-party job-data APIs',
      depth, queryCount: queries.length, jobBoardSitesTargeted: JOB_BOARD_SITES, searchEnginesUsed: engines,
      searchRequestsPlanned: planned.length, searchPagesFetched: fetchedSearchPages,
      searchRequestsFailed: failures, searchFailureDetails: searchFailureDetails.slice(0, 40),
      searchPageDiagnostics: searchPageDiagnostics.slice(0, 20),
      rejectedNonJobUrlCount, rejectedRoleMismatchCount, duplicateCandidateCount,
      rawSearchResults: rawResults, uniqueCandidateUrls: candidates.size + linked.size,
      crawlPagesAttempted: reports.length, crawlPagesMatched: outputJobs.length, crawlStatusCounts: statusCounts,
      matchedJobs: allJobs.length, returnedJobs: outputJobs.length, targetCount: requestedLimit,
      reachedRequestedLimit: outputJobs.length >= requestedLimit,
      moreCandidatesAvailable: candidates.size + linked.size > maxPages,
      truncated: candidates.size + linked.size > maxPages || allJobs.length > requestedLimit,
      note: 'Only public job pages that passed title and location checks are returned. Salary, experience and dates stay unknown when not published. A reachable page does not guarantee that applications are still open.',
      pageReports: reports
    },
    timings: { discovery: discoveryMs, crawl: Date.now() - started - discoveryMs }
  };
}

const toolDefinitions = [{
  name: 'search_public_jobs',
  description: 'Discover job URLs from ordinary public search pages, then crawl and extract real public job postings for a job title and location. No third-party job-data APIs are used.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string' }, jobTitle: { type: 'string' }, location: { type: 'string' },
      countries: { type: 'array', items: { type: 'string' } }, skills: { type: 'array', items: { type: 'string' } },
      keywords: { type: 'array', items: { type: 'string' } }, titleVariants: { type: 'array', items: { type: 'string' } },
      remote: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 1000 },
      depth: { type: 'string', enum: ['standard','deep'] }
    },
    required: ['query','location']
  }
}];

function send(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function sendError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return;
  const id = message.id;
  if (id === undefined || id === null || message.method.startsWith('notifications/')) return;
  if (message.method === 'initialize') {
    send(id, { protocolVersion: message.params?.protocolVersion || '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'nvoid-public-web-crawler', version: '2.0.0' } });
    return;
  }
  if (message.method === 'ping') return send(id, {});
  if (message.method === 'tools/list') return send(id, { tools: toolDefinitions });
  if (message.method === 'tools/call') {
    if (message.params?.name !== 'search_public_jobs') return sendError(id, -32602, 'Unknown tool.');
    try {
      const args = message.params.arguments || {};
      const query = String(args.query || args.jobTitle || '').trim();
      const location = String(args.location || (args.countries || []).join(', ') || '').trim();
      if (!query || !location) throw new Error('A job title and location are required.');
      const limit = Number.isFinite(Number(args.limit)) ? Math.min(1000, Math.max(1, Math.floor(Number(args.limit)))) : 500;
      const result = await discover({ ...args, query, jobTitle: query, location }, limit, args.depth === 'standard' ? 'standard' : 'deep');
      const payload = { jobs: result.jobs, searchMetadata: result.report, crawlTimingsMs: result.timings, source: 'Nvoid autonomous public-web crawler', returnedCount: result.jobs.length };
      send(id, { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: false });
    } catch (error) {
      sendError(id, -32000, error instanceof Error ? error.message : String(error));
    }
    return;
  }
  sendError(id, -32601, 'Unsupported method.');
}

function start() {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', (line) => {
    if (!line.trim()) return;
    try { void handle(JSON.parse(line)).catch((error) => process.stderr.write(String(error) + '\n')); }
    catch { process.stderr.write('Ignored invalid MCP JSON.\n'); }
  });
}

if (require.main === module) start();

module.exports = { JOB_BOARD_SITES, SEARCH_ENGINES, resolveSearchEngines, buildSearchQueries, matchesRole, locationMatch, isPublicIp, safeUrl, isJobUrl, parseSearchHtml, parsePage, allowedByRobots, extractExperience };
