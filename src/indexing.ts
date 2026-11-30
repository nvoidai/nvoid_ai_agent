import { createHash } from "node:crypto";
import { detectSkills } from "./catalog/skills.js";
import { config } from "./config.js";
import { citiesIn, countriesIn, countryByState, describeLocation, getCountry, isRemoteText, stateOf } from "./geo.js";
import { cleanTitle, coSlug, companyKey, experienceOf, isStale, jobTypeOf, levelOf, payOf, qualityOf, noticeOf, remoteCountries, workModeOf } from "./normalize.js";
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

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", middot: "·", hellip: "…" };
const decode = (t: string) => t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => e[0] === "#" ? String.fromCodePoint(Number(e[1].toLowerCase() === "x" ? `0x${e.slice(2)}` : e.slice(1)) || 32) : ENT[e.toLowerCase()] ?? m);
/** A posting's description as clean plain text: HTML (also the escaped HTML some boards send) becomes paragraphs and "- " bullets. */
export function htmlToText(input: string | undefined, max = config.maxDescriptionChars): string {
  let t = input ?? ""; if (!t.trim()) return "";
  if (/&lt;\/?[a-z]/i.test(t) && !/<\/?[a-z]/i.test(t)) t = decode(t); // escaped HTML
  t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<\/?(b|i|u|em|strong|span|a|font|small|sup|sub|code|mark)\b[^>]*>/gi, "") // inline tags vanish without leaving a gap
    .replace(/<\s*li[^>]*>/gi, "\n- ").replace(/<\s*(p|div|h[1-6]|ul|ol|tr)\b[^>]*>|<\s*br\s*\/?>|<\/(p|div|h[1-6]|ul|ol|tr|li)>/gi, "\n").replace(/<[^>]+>/g, " ");
  t = decode(t).replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export type Built = { job: StoredJob; hash: string; description: string } | { reject: string };
export const isRejected = (b: Built | null): b is { reject: string } => !!b && "reject" in b;

/**
 * Normalise one crawled record into the stored shape, with every index reference it needs.
 * Returns null for junk (no title / no http url), or { reject } when the job is real but must not enter the pool:
 * outside the covered countries, stale, or failing the quality gate (spam, pay-to-work, no company ...).
 */
export function buildJob(raw: RawJob, source: SourceRef, ctx: { company?: string; ck?: string }, now = Date.now()): Built | null {
  const rawTitle = (raw.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!raw.url || rawTitle.length < 3 || !/^https?:/i.test(raw.url)) return null;
  const url = canonicalUrl(raw.url);
  const loc = (raw.location ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const company = (raw.company ?? ctx.company ?? "").trim().slice(0, 100) || null;
  const named = countriesIn(loc);                                              // countries the location text names ("Hyderabad, Pakistan") ...
  if (!named.size) { const byState = countryByState(loc); if (byState) named.add(byState); } // ... or that its state names ("Newcastle, New South Wales")
  const cities = citiesIn(loc).filter((c) => !named.size || named.has(c.cc));  // ... a city of another country with the same name is not this one
  const ccs = new Set<string>([...named, ...cities.map((c) => c.cc)]);
  const text = htmlToText(raw.description);
  const workMode = workModeOf(raw, loc, rawTitle, text);
  const remote = !!raw.remote || workMode === "remote" || isRemoteText(loc, rawTitle);
  const remoteCcs = remoteCountries(loc, remote, ccs);

  if (config.focusCountries.length && !([...ccs].some((c) => config.focusCountries.includes(c)) || remoteCcs.some((c) => config.focusCountries.includes(c)))) return { reject: "outside-focus" };
  if (isStale(raw.postedAt, raw.validThrough, config.maxAgeDays, now)) return { reject: "stale" };

  const primary = cities[0]?.cc ?? [...ccs][0];                                 // the country the job belongs to
  const state = primary ? stateOf(primary, loc, cities.filter((c) => c.cc === primary).map((c) => c.id)) : undefined;
  const title = cleanTitle(rawTitle, [...cities.map((c) => c.name), ...(state ? [state.name] : []), ...[...ccs].map((c) => getCountry(c)?.name ?? "")]);
  const q = qualityOf({ title, company, location: loc, remote, description: text, url });
  if (q.reject || q.score < config.minQuality) return { reject: q.reject ?? "low-quality" };

  const pay = payOf({ ...raw, description: text }, primary);
  const exp = experienceOf(`${rawTitle} ${text}`);
  const level = levelOf(title, exp);
  const jobType = jobTypeOf(raw.employmentType, rawTitle);
  const skills = detectSkills(`${title} ${text}`);
  const d = describeLocation(loc, primary);
  const ts = sortTs(raw.postedAt, now);
  const id = jobIdFor(url);
  const fb = `${title}${company ? " at " + company : ""}${loc ? " · " + loc.slice(0, 60) : ""}`;
  // cross-source duplicate key: same employer + same cleaned title + same place (legal suffixes like "Pvt Ltd" are ignored)
  const place = cities[0]?.id ?? (primary && state ? `${primary}:${state.slug}` : foldText(loc).slice(0, 24));
  const dk = createHash("sha1").update(`${companyKey(company)}|${foldText(title)}|${place}`).digest("hex").slice(0, 20);
  const job: StoredJob = {
    id, title, company, location: { raw: loc.slice(0, 200), city: d.city, state: state?.name ?? null, stateSlug: state?.slug ?? null, countryCode: d.countryCode ?? primary ?? null },
    remote, skills, summary: twoLine(text, fb).slice(0, config.maxSummaryChars), postedAt: Number.isFinite(Date.parse(raw.postedAt ?? "")) ? new Date(Date.parse(raw.postedAt!)).toISOString() : null,
    employmentType: jobType, workMode, level, experience: exp, quality: q.score, validThrough: Number.isFinite(Date.parse(raw.validThrough ?? "")) ? new Date(Date.parse(raw.validThrough!)).toISOString() : null,
    salary: pay, noticePeriodDays: noticeOf(text), source, url, applyUrl: canonicalUrl(raw.applyUrl ?? raw.url), firstSeen: new Date(now).toISOString(),
    _i: { tok: titleHeads(title), loc: locHeads(loc), city: [...new Set(cities.map((c) => c.id))], region: [...new Set(cities.map((c) => c.region))], cc: [...ccs], skill: skills, co: company ? coSlug(company) : "", src: source.id, ts, ck: ctx.ck, dk,
      st: state ? `${state.cc}:${state.slug}` : "", jt: jobType, wm: workMode ?? "", lv: level ?? "", sal: pay ? { cur: pay.currency, min: pay.min, max: pay.max } : undefined, ir: remoteCcs },
  };
  const hash = createHash("sha1").update(`${title}|${loc}|${url}|${job.postedAt}|${job.summary}|${remote}|${pay?.label}|${level}|${jobType}|${text.length}`).digest("hex").slice(0, 12);
  return { job, hash, description: text };
}
