import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import { cityKeys, isRemoteText } from "./geo.js";
import { foldText } from "./titles.js";

export interface RawJob {
  title: string; company?: string; location?: string; url: string; applyUrl?: string;
  description?: string; salary?: string; postedAt?: string; remote?: boolean;
}
export interface Job {
  id: string; url: string; applyUrl: string; title: string; company: string; companyId: number | null;
  location: string; cities: string[]; remote: boolean; description: string; salary: string; postedAt: string;
  source: "public" | "nvoidai"; provider: string; firstSeen: string; lastSeen: string; status: string;
}
export interface CompanyRow {
  id: number; name: string; careers_url: string | null; ats_type: string | null; ats_token: string | null;
  last_crawled: string | null; last_status: string | null; job_count: number; locations: string | null;
}

let _db: DatabaseSync | undefined;
export function db(): DatabaseSync {
  if (_db) return _db;
  if (config.dbPath !== ":memory:") mkdirSync(path.dirname(config.dbPath), { recursive: true });
  _db = new DatabaseSync(config.dbPath);
  _db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS companies(
      id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, careers_url TEXT, ats_type TEXT, ats_token TEXT,
      locations TEXT, last_crawled TEXT, last_status TEXT, job_count INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS jobs(
      id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, apply_url TEXT, title TEXT NOT NULL, company TEXT, company_id INTEGER,
      location TEXT, cities TEXT, remote INTEGER DEFAULT 0, description TEXT, salary TEXT, posted_at TEXT,
      source TEXT NOT NULL, provider TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, status TEXT DEFAULT 'open');
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, source);
    CREATE INDEX IF NOT EXISTS jobs_company ON jobs(company_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(title, company, description, tokenize='porter unicode61');
    CREATE TABLE IF NOT EXISTS applications(
      job_id TEXT, profile_id TEXT, title TEXT, company TEXT, url TEXT, status TEXT, method TEXT, notes TEXT,
      score REAL, applied_at TEXT, PRIMARY KEY(job_id, profile_id));
    CREATE TABLE IF NOT EXISTS recommended(profile_id TEXT, job_id TEXT, sent_at TEXT, PRIMARY KEY(profile_id, job_id));
    CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, json TEXT NOT NULL);
  `);
  return _db;
}

export const rows = (sql: string, ...p: any[]) => db().prepare(sql).all(...p) as any[];
export const one = (sql: string, ...p: any[]) => db().prepare(sql).get(...p) as any | undefined;
export const run = (sql: string, ...p: any[]) => db().prepare(sql).run(...p);
export const nowIso = () => new Date().toISOString();

export function canonicalUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|gh_src|source$|ref$|lever-source)/i.test(k)) x.searchParams.delete(k);
    return x.href.replace(/\/+$/, "");
  } catch { return u; }
}
export const jobIdFor = (url: string) => createHash("sha1").update(canonicalUrl(url)).digest("hex").slice(0, 16);

export function upsertJob(raw: RawJob, meta: { source: "public" | "nvoidai"; provider: string; companyId?: number; company?: string }): { id: string; isNew: boolean } {
  const url = canonicalUrl(raw.url);
  const id = jobIdFor(url);
  const location = (raw.location ?? "").slice(0, 300);
  const cities = cityKeys(`${location} ${/\b(in|at)\s+([A-Za-z ]{3,30})$/i.exec(raw.title)?.[2] ?? ""}`);
  const remote = raw.remote || isRemoteText(location, raw.title);
  const company = raw.company ?? meta.company ?? "";
  const now = nowIso();
  const existed = !!one("SELECT 1 x FROM jobs WHERE id = ?", id);
  run(
    `INSERT INTO jobs(id,url,apply_url,title,company,company_id,location,cities,remote,description,salary,posted_at,source,provider,first_seen,last_seen,status)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'open')
     ON CONFLICT(url) DO UPDATE SET apply_url=excluded.apply_url,title=excluded.title,company=excluded.company,location=excluded.location,
       cities=excluded.cities,remote=excluded.remote,description=excluded.description,salary=excluded.salary,posted_at=excluded.posted_at,
       provider=excluded.provider,last_seen=excluded.last_seen,status='open'`,
    id, url, canonicalUrl(raw.applyUrl ?? raw.url), raw.title.trim(), company, meta.companyId ?? null, location, ` ${cities.join(" ")} `,
    remote ? 1 : 0, (raw.description ?? "").slice(0, 8000), raw.salary ?? "", raw.postedAt ?? "", meta.source, meta.provider, now, now,
  );
  const rowid = one("SELECT rowid r FROM jobs WHERE id = ?", id).r;
  run("DELETE FROM jobs_fts WHERE rowid = ?", rowid);
  run("INSERT INTO jobs_fts(rowid,title,company,description) VALUES(?,?,?,?)", rowid, foldText(raw.title), foldText(company), foldText((raw.description ?? "").slice(0, 8000)));
  return { id, isNew: !existed };
}

export function closeMissing(companyId: number, crawlStartedAt: string): number {
  return Number(run("UPDATE jobs SET status='closed' WHERE company_id=? AND status='open' AND source!='nvoidai' AND last_seen < ?", companyId, crawlStartedAt).changes);
}
export function closeJob(id: string) { run("UPDATE jobs SET status='closed' WHERE id=?", id); }
export function expireStale(): number {
  const cutoff = new Date(Date.now() - config.closeAfterDays * 86_400_000).toISOString();
  return Number(run("UPDATE jobs SET status='closed' WHERE status='open' AND source!='nvoidai' AND last_seen < ?", cutoff).changes);
}

export function rowToJob(r: any): Job {
  return {
    id: r.id, url: r.url, applyUrl: r.apply_url || r.url, title: r.title, company: r.company ?? "", companyId: r.company_id,
    location: r.location ?? "", cities: String(r.cities ?? "").trim().split(/\s+/).filter(Boolean), remote: !!r.remote,
    description: r.description ?? "", salary: r.salary ?? "", postedAt: r.posted_at ?? "", source: r.source, provider: r.provider ?? "",
    firstSeen: r.first_seen, lastSeen: r.last_seen, status: r.status,
  };
}
export function getJob(id: string): Job | undefined { const r = one("SELECT * FROM jobs WHERE id=?", id); return r ? rowToJob(r) : undefined; }

/** FTS candidates for a title query, best text matches first. */
export function candidateJobs(ftsQuery: string, limit = 5000): Job[] {
  return rows(
    `SELECT j.* FROM jobs_fts JOIN jobs j ON j.rowid = jobs_fts.rowid
     WHERE jobs_fts MATCH ? AND j.status='open' ORDER BY bm25(jobs_fts, 10, 2, 1) LIMIT ?`, ftsQuery, limit,
  ).map(rowToJob);
}
export interface BrowseJobsParams {
  query?: string;
  location?: string;
  company?: string;
  provider?: string;
  remote?: boolean;
  page?: number;
  limit?: number;
  sort?: "newest" | "title" | "company";
}

export function browseJobs(p: BrowseJobsParams = {}) {
  const requestedPage = Number(p.page ?? 1);
  const requestedLimit = Number(p.limit ?? 24);
  const page = Number.isInteger(requestedPage) ? Math.min(100_000, Math.max(1, requestedPage)) : 1;
  const limit = Number.isInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 24;
  const clauses = ["status='open'"];
  const values: Array<string | number> = [];

  const query = p.query?.trim();
  if (query) {
    const pattern = `%${query.slice(0, 180)}%`;
    clauses.push("(title LIKE ? COLLATE NOCASE OR company LIKE ? COLLATE NOCASE OR description LIKE ? COLLATE NOCASE)");
    values.push(pattern, pattern, pattern);
  }

  const location = p.location?.trim();
  if (location) {
    const pattern = `%${location.slice(0, 120)}%`;
    clauses.push("(location LIKE ? COLLATE NOCASE OR cities LIKE ? COLLATE NOCASE)");
    values.push(pattern, pattern);
  }

  const company = p.company?.trim();
  if (company) {
    clauses.push("company LIKE ? COLLATE NOCASE");
    values.push(`%${company.slice(0, 120)}%`);
  }

  const provider = p.provider?.trim();
  if (provider) {
    clauses.push("provider = ? COLLATE NOCASE");
    values.push(provider.slice(0, 80));
  }

  if (p.remote !== undefined) {
    clauses.push("remote = ?");
    values.push(p.remote ? 1 : 0);
  }

  const where = clauses.join(" AND ");
  const orderBy = p.sort === "title"
    ? "title COLLATE NOCASE ASC, company COLLATE NOCASE ASC, last_seen DESC"
    : p.sort === "company"
      ? "company COLLATE NOCASE ASC, title COLLATE NOCASE ASC, last_seen DESC"
      : "CASE WHEN posted_at != '' THEN posted_at ELSE last_seen END DESC, last_seen DESC";
  const total = Number(one(`SELECT COUNT(*) n FROM jobs WHERE ${where}`, ...values)?.n ?? 0);
  const jobs = rows(
    `SELECT * FROM jobs WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    ...values,
    limit,
    (page - 1) * limit,
  ).map(rowToJob);

  return { total, page, limit, jobs };
}

export function stats() {
  return {
    openJobs: one("SELECT COUNT(*) n FROM jobs WHERE status='open'").n,
    bySource: rows("SELECT source, COUNT(*) n FROM jobs WHERE status='open' GROUP BY source"),
    byProvider: rows("SELECT provider, COUNT(*) n FROM jobs WHERE status='open' GROUP BY provider ORDER BY n DESC"),
    companies: one("SELECT COUNT(*) n FROM companies").n,
    companiesWithJobs: one("SELECT COUNT(*) n FROM companies WHERE job_count > 0").n,
    lastCrawl: one("SELECT MAX(last_crawled) t FROM companies").t,
  };
}

// ---- companies
export function upsertCompany(c: { name: string; careersUrl?: string; atsType?: string; atsToken?: string; locations?: string[] }): CompanyRow {
  run(
    `INSERT INTO companies(name,careers_url,ats_type,ats_token,locations) VALUES(?,?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET careers_url=COALESCE(excluded.careers_url,careers_url), ats_type=COALESCE(excluded.ats_type,ats_type),
       ats_token=COALESCE(excluded.ats_token,ats_token), locations=COALESCE(excluded.locations,locations)`,
    c.name, c.careersUrl ?? null, c.atsType ?? null, c.atsToken ?? null, c.locations?.length ? c.locations.join(",") : null,
  );
  return one("SELECT * FROM companies WHERE name=?", c.name);
}
export const listCompanies = (): CompanyRow[] => rows("SELECT * FROM companies ORDER BY name");
export function markCrawled(id: number, status: string, jobCount: number) {
  run("UPDATE companies SET last_crawled=?, last_status=?, job_count=? WHERE id=?", nowIso(), status, jobCount, id);
}
export function setAts(id: number, type: string, token: string) { run("UPDATE companies SET ats_type=?, ats_token=? WHERE id=?", type, token, id); }

// ---- applications / profiles
export const hasApplied = (jobId: string, profileId: string) => !!one("SELECT 1 x FROM applications WHERE job_id=? AND profile_id=?", jobId, profileId);
export function addApplication(a: { jobId: string; profileId: string; title: string; company: string; url: string; status: string; method: string; notes?: string; score?: number }) {
  run("INSERT OR REPLACE INTO applications VALUES(?,?,?,?,?,?,?,?,?,?)", a.jobId, a.profileId, a.title, a.company, a.url, a.status, a.method, a.notes ?? "", a.score ?? 0, nowIso());
}
export const listApplications = (profileId: string) => rows("SELECT * FROM applications WHERE profile_id=? ORDER BY applied_at DESC", profileId);
export const saveProfile = (id: string, p: unknown) => run("INSERT OR REPLACE INTO profiles VALUES(?,?)", id, JSON.stringify(p));
export const getProfile = (id: string): any | undefined => { const r = one("SELECT json FROM profiles WHERE id=?", id); return r ? JSON.parse(r.json) : undefined; };
export const allProfiles = (): any[] => rows("SELECT json FROM profiles").map((r) => JSON.parse(r.json));
