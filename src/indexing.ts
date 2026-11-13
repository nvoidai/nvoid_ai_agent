import { createHash } from "node:crypto";
import { detectSkills } from "./catalog/skills.js";
import { config } from "./config.js";
import { citiesIn, countriesIn, describeLocation, isRemoteText } from "./geo.js";
import { twoLine } from "./summary.js";
import { expand, foldText, slugify, tokens } from "./titles.js";
import type { RawJob, SourceRef, StoredJob } from "./types.js";

export function canonicalUrl(u: string): string {
  try {
    const x = new URL(u); x.hash = "";
    for (const key of [...x.searchParams.keys()]) if (/^(utm_|gh_src|gh_jid$|source$|ref$|lever-source|src$)/i.test(key)) x.searchParams.delete(key);
    return x.href.replace(/\/+$/, "");
  } catch { return u; }
}
export const jobIdFor = (url: string) => createHash("sha1").update(canonicalUrl(url)).digest("hex").slice(0, 16);

/** The head of a synonym group: developer = engineer = programmer, so "java engineer" finds "Java Developer". */
export const head = (t: string) => expand(t)[0];
export const titleHeads = (title: string): string[] => [...new Set(tokens(title).map(head))].slice(0, 12);

const LOC_IGNORE = new Set(["remote", "india", "usa", "united", "states", "kingdom", "area", "region", "district", "office", "hybrid", "onsite", "site", "city", "state", "province", "county", "worldwide", "anywhere", "and", "the", "nan"]);
export const locHeads = (loc: string): string[] => [...new Set(foldText(loc).split(" ").filter((t) => t.length >= 3 && !LOC_IGNORE.has(t) && !/^\d+$/.test(t)))].slice(0, 8);

function sortTs(postedAt: string | undefined, now: number): number {
  const t = Date.parse(postedAt ?? "");
  return Number.isFinite(t) && t <= now + 86_400_000 && t > now - 3 * 365 * 86_400_000 ? t : now;
}

/** Normalise one crawled record into the stored shape, with every index reference it needs. Returns null for junk. */
export function buildJob(raw: RawJob, source: SourceRef, ctx: { company?: string; ck?: string }, now = Date.now()): { job: StoredJob; hash: string } | null {
  const title = (raw.title ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
  if (!raw.url || title.length < 3 || !/^https?:/i.test(raw.url)) return null;
  const url = canonicalUrl(raw.url);
  const loc = (raw.location ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const company = (raw.company ?? ctx.company ?? "").trim().slice(0, 100) || null;
  const remote = !!raw.remote || isRemoteText(loc, title);
  const cities = citiesIn(loc);
  const ccs = new Set<string>([...countriesIn(loc), ...cities.map((c) => c.cc)]);
  const text = `${title} ${raw.description ?? ""}`;
  const skills = detectSkills(text);
  const d = describeLocation(loc, [...ccs][0]);
  const ts = sortTs(raw.postedAt, now);
  const id = jobIdFor(url);
  const fb = `${title}${company ? " at " + company : ""}${loc ? " · " + loc.slice(0, 60) : ""}`;
  const dk = createHash("sha1").update(`${foldText(company ?? "")}|${foldText(title)}|${cities[0]?.id ?? foldText(loc).slice(0, 24)}`).digest("hex").slice(0, 20);
  const salary = raw.salaryMin || raw.salaryMax || raw.salary ? { min: raw.salaryMin ?? null, max: raw.salaryMax ?? null, currency: raw.currency ?? null, raw: raw.salary ?? null } : null;
  const job: StoredJob = {
    id, title, company, location: { raw: loc.slice(0, 200), city: d.city, countryCode: d.countryCode ?? ([...ccs][0] ?? null) },
    remote, skills, summary: twoLine(raw.description, fb).slice(0, config.maxSummaryChars), postedAt: Number.isFinite(Date.parse(raw.postedAt ?? "")) ? new Date(Date.parse(raw.postedAt!)).toISOString() : null,
    employmentType: raw.employmentType ?? null, salary, source, url, applyUrl: canonicalUrl(raw.applyUrl ?? raw.url), firstSeen: new Date(now).toISOString(),
    _i: { tok: titleHeads(title), loc: locHeads(loc), city: [...new Set(cities.map((c) => c.id))], region: [...new Set(cities.map((c) => c.region))], cc: [...ccs], skill: skills, co: company ? slugify(company) : "", src: source.id, ts, ck: ctx.ck, dk },
  };
  const hash = createHash("sha1").update(`${title}|${loc}|${url}|${job.postedAt}|${job.summary}|${remote}`).digest("hex").slice(0, 12);
  return { job, hash };
}
