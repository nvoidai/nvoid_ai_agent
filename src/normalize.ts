/**
 * Everything that turns a raw posting into clean, filterable data, for every country:
 * salary (always annual, in the posting's currency), job type, work mode, level, years of experience, a cleaned title, and a quality gate.
 * Pure functions with no database: easy to test (test/india.test.ts).
 */
import { COUNTRIES } from "./catalog/countries.js";
import { norm } from "./geo.js";

// ------------------------------------------------------------------ salary (always ANNUAL, in the currency the posting uses)
export interface Pay { min: number; max: number; currency: string; period: "year"; label: string }
const LAKH = 100_000, CRORE = 10_000_000;
export const CURRENCY_OF = new Map(COUNTRIES.map((c) => [c.code, c.currency]));
const SYMBOL: Record<string, string> = { INR: "₹", USD: "$", GBP: "£", EUR: "€", CAD: "C$", AUD: "A$", SGD: "S$", AED: "AED ", SAR: "SAR ", PKR: "PKR " };
const USD_PER: Record<string, number> = { INR: 0.012, PKR: 0.0036, USD: 1, GBP: 1.27, EUR: 1.08, CAD: 0.73, AUD: 0.66, SGD: 0.74, AED: 0.27, SAR: 0.27 }; // only used to reject absurd numbers, never to convert what is stored
export const KNOWN_CURRENCIES = new Set(Object.keys(USD_PER));

/** "$" means US dollars in the US, Canadian in Canada, Australian in Australia, Singapore dollars in Singapore. */
export function detectCurrency(text: string, cc?: string): string | undefined {
  if (/\bUS\$|\bUSD\b/i.test(text)) return "USD";
  if (/\bA\$|\bAU\$|\bAUD\b/i.test(text)) return "AUD";
  if (/\bC\$|\bCA\$|\bCAD\b/i.test(text)) return "CAD";
  if (/\bS\$|\bSGD\b/i.test(text)) return "SGD";
  if (/£|\bGBP\b/i.test(text)) return "GBP";
  if (/€|\bEUR\b|\beuros?\b/i.test(text)) return "EUR";
  if (/\bAED\b|\bDhs?\b|\bdirhams?\b/i.test(text)) return "AED";
  if (/\bSAR\b|﷼|\briyals?\b/i.test(text)) return "SAR";
  if (/\bPKR\b/i.test(text)) return "PKR";
  if (/₹|\bINR\b|\bLPA\b|\blakhs?\b|\blacs?\b/i.test(text)) return cc === "PK" && !/₹|\bINR\b|\bLPA\b/i.test(text) ? "PKR" : "INR";
  if (/\bRs\.?\s*\d|\brupees?\b/i.test(text)) return cc === "PK" ? "PKR" : "INR";
  if (/\$/.test(text)) return cc === "CA" ? "CAD" : cc === "AU" ? "AUD" : cc === "SG" ? "SGD" : "USD";
  return undefined;
}
const unitMul = (u?: string) => (!u ? 1 : /^k$/i.test(u) ? 1_000 : /^m$/i.test(u) ? 1_000_000 : /^(l|lakhs?|lacs?|lac)$/i.test(u) ? LAKH : /^(cr|crores?)$/i.test(u) ? CRORE : 1);
/** "120,000"  "60.000" (German)  "4,5"  "1.250,50"  "75000.50" */
function num(s: string): number {
  if (/^\d{1,2}(,\d{2})+,\d{3}(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, "")); // 6,00,000 (Indian grouping)
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^\d+,\d{1,2}$/.test(s)) return Number(s.replace(",", "."));
  return Number(s.replace(/,/g, ""));
}
type Per = "year" | "month" | "week" | "day" | "hour";
const periodIn = (t: string): Per | undefined => /per\s*month|\/\s*mo(?:nth)?\b|\bp\.?m\.?\b|monthly|a month/i.test(t) ? "month" : /per\s*(?:annum|year|yr)|\/\s*(?:yr|year)|\bp\.?a\.?\b|annual(?:ly)?|yearly|\bctc\b|\blpa\b|a year/i.test(t) ? "year"
  : /per\s*hour|\/\s*hr\b|hourly|an hour|\/\s*h\b/i.test(t) ? "hour" : /per\s*day|daily|a day/i.test(t) ? "day" : /per\s*week|weekly|a week/i.test(t) ? "week" : undefined;
/** JSON-LD / ATS unit names: YEAR, MONTH, WEEK, DAY, HOUR */
const unitPeriod = (u: string | undefined): Per | undefined => (/^(year|annual|yr)/i.test(u ?? "") ? "year" : /^month/i.test(u ?? "") ? "month" : /^week/i.test(u ?? "") ? "week" : /^day/i.test(u ?? "") ? "day" : /^hour/i.test(u ?? "") ? "hour" : undefined);
const FACTOR: Record<Per, number> = { year: 1, month: 12, week: 52, day: 260, hour: 2080 };
/** With no period given: a small number is a monthly (or hourly) pay, a big one is a yearly pay. The cut-offs are per currency. */
function guessPeriod(v: number, cur: string): Per {
  if (cur === "INR") return v < 200_000 ? "month" : "year";
  if (cur === "PKR") return v < 1_500_000 ? "month" : "year";
  if (cur === "AED" || cur === "SAR") return v < 100_000 ? "month" : "year";
  if (cur === "SGD") return v < 30_000 ? "month" : "year";
  return v < 500 ? "hour" : v < 8_000 ? "month" : "year";
}
const fmtN = (n: number) => Math.round(n).toLocaleString("en-US");
export function payLabel(min: number, max: number, cur: string): string {
  if (cur === "INR" && max >= LAKH) { const f = (v: number) => (Math.round((v / LAKH) * 10) / 10).toString(); return min === max ? `₹${f(min)} LPA` : `₹${f(min)}–${f(max)} LPA`; }
  const sym = SYMBOL[cur] ?? `${cur} `;
  return min === max ? `${sym}${fmtN(min)} / year` : `${sym}${fmtN(min)}–${fmtN(max)} / year`;
}
function finish(cur: string, lo: number, hi: number, per: Per | undefined): Pay | null {
  if (lo > hi) [lo, hi] = [hi, lo];
  const p = per ?? guessPeriod(hi, cur), f = FACTOR[p];
  const min = Math.round(lo * f), max = Math.round(hi * f), usd = (max * (USD_PER[cur] ?? 0)) , usdMin = min * (USD_PER[cur] ?? 0);
  if (!KNOWN_CURRENCIES.has(cur) || usd < 1_000 || usd > 3_000_000 || usdMin < 500 || max > min * 20) return null; // absurd = not a salary (a phone number, a funding round, a typo)
  return { min, max, currency: cur, period: "year", label: payLabel(min, max, cur) };
}

const CUR = String.raw`(?:US\$|A\$|C\$|S\$|CA\$|AU\$|[$£€₹]|\b(?:AED|SAR|SR|PKR|INR|USD|EUR|GBP|CAD|AUD|SGD|Rs|Dhs?)\b\.?)`;
const NUM = String.raw`(\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?|\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(k|m|lakhs?|lacs?|lac|l|cr|crores?)?\b`;
const AMOUNT = new RegExp(`(${CUR})\\s*${NUM}\\s*${UNIT}(?:\\s*(?:-|–|—|to)\\s*(?:${CUR})?\\s*${NUM}\\s*${UNIT})?`, "gi");
const SAL_CONTEXT = /(salary|ctc|compensation|package|stipend|remuneration|\bpay\b|pay range|base pay|offering|up to|upto|earn)/i;

/** Read a salary out of free text ("₹12-18 LPA", "$120k–$150k", "£50,000 per annum", "AED 15,000 per month", "€60.000 – 75.000"). `strict` = the text is a job description, so a pay word must be nearby. */
export function parseSalaryText(text: string | undefined, cc?: string, strict = false): Pay | null {
  if (!text) return null;
  const t = text.slice(0, 6000);
  let m = /(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)\s*(?:lpa|l\.p\.a\.?|lakhs?|lacs?)\b/i.exec(t);
  if (m) return finish(cc === "PK" && !/lpa/i.test(m[0]) ? "PKR" : "INR", Number(m[1]) * LAKH, Number(m[2]) * LAKH, "year");
  m = /(\d+(?:\.\d+)?)\s*(?:lpa|l\.p\.a\.?)\b/i.exec(t) ?? /(\d+(?:\.\d+)?)\s*(?:lakhs?|lacs?)\s*(?:per\s*annum|p\.a\.?|pa)\b/i.exec(t);
  if (m) return finish("INR", Number(m[1]) * LAKH, Number(m[1]) * LAKH, "year");
  for (const x of t.matchAll(AMOUNT)) {
    const at = x.index ?? 0, before = t.slice(Math.max(0, at - 60), at), after = t.slice(at + x[0].length, at + x[0].length + 36);
    const per = periodIn(after) ?? periodIn(before.slice(-14));
    if (strict && !SAL_CONTEXT.test(before) && !per) continue;
    const cur = detectCurrency(x[1], cc) ?? detectCurrency(x[0], cc); if (!cur) continue;
    const u2 = x[5] ?? x[3], u1 = x[3] ?? x[5];
    const lo = num(x[2]) * unitMul(u1), hi = x[4] ? num(x[4]) * unitMul(u2) : lo;
    const pay = finish(cur, lo, hi, per); if (pay) return pay;
  }
  return null;
}
/** A salary from an ATS / JSON-LD (numbers + currency + period) or from text; always annual, in the currency the posting uses. */
export function payOf(raw: { salary?: string; salaryMin?: number; salaryMax?: number; currency?: string; salaryPeriod?: string; description?: string }, cc?: string): Pay | null {
  const local = cc ? CURRENCY_OF.get(cc) : undefined;
  if (raw.salaryMin || raw.salaryMax) {
    const cur = (raw.currency ?? "").toUpperCase() || detectCurrency(raw.salary ?? "", cc) || local;
    const pay = cur ? finish(cur, raw.salaryMin ?? raw.salaryMax!, raw.salaryMax ?? raw.salaryMin!, unitPeriod(raw.salaryPeriod) ?? periodIn(raw.salaryPeriod ?? "")) : null;
    if (pay) return pay;
  }
  return parseSalaryText(raw.salary, cc) ?? parseSalaryText(raw.description, cc, true);
}

// ------------------------------------------------------------------ type, mode, level, experience
export type JobType = "full-time" | "part-time" | "contract" | "internship" | "freelance" | "temporary";
export type WorkMode = "remote" | "hybrid" | "onsite";
export type Level = "fresher" | "junior" | "mid" | "senior" | "lead" | "manager";
export const JOB_TYPES: JobType[] = ["full-time", "part-time", "contract", "internship", "freelance", "temporary"];
export const WORK_MODES: WorkMode[] = ["remote", "hybrid", "onsite"];
export const LEVELS: Level[] = ["fresher", "junior", "mid", "senior", "lead", "manager"];

export function jobTypeOf(rawType: string | undefined, title: string): JobType {
  const r = (rawType ?? "").toLowerCase();
  if (/intern/.test(r)) return "internship"; if (/part/.test(r)) return "part-time"; if (/free\s?lanc/.test(r)) return "freelance";
  if (/contract|c2h|temp-to|consult/.test(r)) return "contract"; if (/temp|seasonal/.test(r)) return "temporary"; if (/full|perm|regular/.test(r)) return "full-time";
  const t = title.toLowerCase();
  if (/\b(intern|internship|trainee|apprentice)\b/.test(t)) return "internship";
  if (/\bpart[- ]time\b/.test(t)) return "part-time"; if (/\bfree\s?lance(r)?\b/.test(t)) return "freelance";
  if (/\b(contract|contractual|c2h|contract[- ]to[- ]hire)\b/.test(t)) return "contract"; if (/\btemporary\b/.test(t)) return "temporary";
  return "full-time"; // most postings; the type is only reported as something else when the posting says so
}
export function workModeOf(raw: { remote?: boolean }, loc: string, title: string, description = ""): WorkMode | null {
  const head = `${loc} ${title}`.toLowerCase();
  if (/\bhybrid\b/.test(head) || /\bhybrid (work|model|mode|role)\b/.test(description.slice(0, 2500).toLowerCase())) return "hybrid";
  if (raw.remote || /\b(remote|work from home|wfh|work from anywhere)\b/.test(head) || /\b(fully remote|100% remote|remote[- ]first position)\b/.test(description.slice(0, 2500).toLowerCase())) return "remote";
  return loc.trim() ? "onsite" : null;
}
export function experienceOf(text: string): { min: number; max: number } | null {
  const t = text.slice(0, 6000);
  let m = /(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)/i.exec(t);
  if (m && Number(m[1]) <= Number(m[2]) && Number(m[2]) <= 40) return { min: Number(m[1]), max: Number(m[2]) };
  m = /(?:minimum|at least|min\.?|over)\s*(?:of\s*)?(\d{1,2})\s*\+?\s*(?:years?|yrs?)/i.exec(t) ?? /(\d{1,2})\s*\+\s*(?:years?|yrs?)/i.exec(t) ?? /(\d{1,2})\s*(?:years?|yrs?)\s*(?:of\s*)?(?:relevant\s*|work\s*|professional\s*)?(?:experience|exp)/i.exec(t);
  return m && Number(m[1]) <= 40 ? { min: Number(m[1]), max: Math.max(Number(m[1]), Number(m[1])) } : null;
}
export function levelOf(title: string, exp: { min: number; max: number } | null): Level | null {
  const t = title.toLowerCase();
  if (/\b(head of|director|vp|vice president|chief|general manager|engineering manager|avp|svp|evp|cxo)\b/.test(t) || /\bassociate (director|vice|partner|principal)\b/.test(t)) return "manager";
  if (/\b(lead|principal|staff|architect|tech lead|team lead)\b/.test(t)) return "lead";
  if (/\b(senior|sr\.?|sde[- ]?(iii|3)|sse)\b/.test(t) || /\b(iii|iv)\b$/.test(t)) return "senior";
  if (/\b(intern|internship|trainee|fresher|freshers|graduate|apprentice|campus|entry[- ]level)\b/.test(t)) return "fresher";
  if (/\b(junior|jr\.?|associate|sde[- ]?(i|1)|level 1)\b/.test(t)) return "junior";
  if (exp) return exp.max <= 1 ? "fresher" : exp.min <= 2 ? "junior" : exp.min <= 5 ? "mid" : "senior";
  return null;
}

// ------------------------------------------------------------------ title cleaning, company key, quality gate
const KEEP_UPPER = new Set(["qa", "ui", "ux", "hr", "sap", "aws", "sql", "api", "it", "php", "abap", "erp", "crm", "bi", "ml", "ai", "sde", "sdet", "qc", "seo", "sem", "smm", "bpo", "kpo", "ca", "cfo", "cto", "ceo", "sre", "etl", "iot", "vlsi", "cad", "gis", "mis", "gst", "tds", "hvac", "ios", "js", "ci", "cd", "ii", "iii", "iv", "ar", "vr", "nlp", "llm", "gcp", "net"]);
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(/-])([a-z])([a-z]*)/g, (_m, p, a, rest) => p + (KEEP_UPPER.has(a + rest) ? (a + rest).toUpperCase() : a.toUpperCase() + rest)).replace(/\bIos\b/g, "iOS");
/** `places` = the city, state and country names of the job, so a trailing "- Austin, Texas" is cut from the title. */
export function cleanTitle(input: string, places: string[] = []): string {
  let t = input.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ").replace(/[\u200b-\u200f\u2028\u2029]/g, "").replace(/\s+/g, " ").trim();
  t = t.replace(/^\W*(urgent(ly)?\s+(hiring|required|requirement|opening)s?|hiring|we are hiring|walk[- ]?in(\s+drive)?|immediate(ly)?\s+(joiners?|hiring))\W*/i, "").replace(/\[(?:hiring|urgent|new|remote)\]\s*/gi, "");
  const placeRe = places.filter(Boolean).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "(?!)";
  const placeTail = new RegExp(`\\s*(?:[-–|,]\\s*|[(\\[])(?:${placeRe})(?:\\s*,\\s*(?:${placeRe}))*[)\\]]?\\s*$`, "i");
  // trailing noise comes in any order ("Dev (REQ-1) - Pune", "Dev - Pune (REQ-1)", "Dev (Remote) - Noida"), so strip until nothing changes
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(/\s*[(\[](?:req(?:uisition)?|job|ref|id|jr|r)[\s#:_-]*[\w-]+[)\]]\s*$/i, "").replace(/\s*[-–|:]\s*(?:req(?:uisition)?|job|ref|id|jr)[\s#:_-]*[\w-]+\s*$/i, "")
      .replace(/\s*[(\[](?:remote|hybrid|on-?site|work from home|wfh|full[- ]time|part[- ]time)[)\]]\s*$/i, "").replace(/\s*[-–|]\s*(?:remote|hybrid|work from home)\s*$/i, "").replace(placeTail, "").trim();
    if (t === before) break;
  }
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length > 6 && letters.replace(/[^A-Z]/g, "").length / letters.length > 0.7) t = titleCase(t);
  return t.replace(/\s{2,}/g, " ").replace(/^[\s\-–|:,]+|[\s\-–|:,]+$/g, "").slice(0, 140);
}
const CO_NOISE = /\b(pvt|private|ltd|limited|inc|llc|llp|corp|corporation|co|india|technologies|technology|solutions|services|systems|software|labs|group)\b/g;
/** the key a company is indexed and searched by: "Tata Consultancy Services Pvt Ltd" and "tata consultancy" are the same company */
export const coSlug = (c: string | null | undefined) => { const key = companyKey(c); return (key || (c ?? "").toLowerCase()).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); };
export const companyKey = (c: string | null | undefined) => (c ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(CO_NOISE, " ").replace(/\s+/g, " ").trim();

const SPAM: [RegExp, string][] = [
  [/(registration|security|joining|training|processing|refundable)\s+(fee|deposit|charges?)/i, "pay-to-work"],
  [/\b(earn|make)\s+(up\s*to\s*)?(₹|rs\.?|inr)?\s*[\d,]+\s*(\/|per)\s*(day|daily|hour|week)\b/i, "earn-per-day"],
  [/(no experience|without experience).{0,40}(earn|income|₹|rs\.?)/i, "earn-no-experience"],
  [/\b(whatsapp|telegram)\s*(us|now|number|:|me)\b|\bwhats\s?app\s*[:+]?\s*\+?\d{8,}/i, "chat-contact"],
  [/\b(100%|guaranteed)\s+(job|placement|selection)\b/i, "guaranteed-job"],
  [/\b(mlm|network marketing|multi[- ]level|crypto trading|forex trading|binary options)\b/i, "mlm-or-trading"],
  [/\b(wire transfer|western union|gift cards?|cash(?:ier'?s)? checks?|money mule|payment processing agent)\b/i, "payment-scam"],
  [/\b(mystery shopper|envelope stuffing|assembly work from home|reshipping|package forwarding)\b/i, "known-scam"],
  [/\bcopy[\s-]*paste\b.{0,30}\b(job|work|earn)/i, "copy-paste-work"],
  [/\b(typing|data entry|form filling)\s+(work|job)s?\s+(from home|at home).{0,60}(earn|₹|rs\.?)/i, "typing-scam"],
];
export interface QualityIn { title: string; company: string | null; location: string; remote: boolean; description?: string; url: string }
export function qualityOf(j: QualityIn): { score: number; reject?: string } {
  const text = `${j.title} ${(j.description ?? "").slice(0, 4000)}`;
  for (const [re, why] of SPAM) if (re.test(text)) return { score: 0, reject: why };
  let s = 100;
  if (!j.company) s -= 30;
  if (j.title.length < 4 || j.title.length > 110) s -= 20;
  if (/^[\d\W_]+$/.test(j.title) || (j.title.match(/[!?$₹]{2,}/g) ?? []).length) s -= 40;
  if (!j.location.trim() && !j.remote) s -= 25;
  if (!(j.description ?? "").trim()) s -= 10;
  if (!/^https:\/\//i.test(j.url)) s -= 10;
  return s < 50 ? { score: s, reject: "low-quality" } : { score: s };
}

/**
 * Which countries can a remote job be done from? Its own country, plus every country when it says worldwide / anywhere / global,
 * plus the countries of a region it names (APAC, EMEA, MENA, North America). A plain "Remote" (usually one home country) adds nothing.
 */
const WORLD = /\b(worldwide|anywhere|global|globally|international|work from anywhere|any ?location)\b/i;
const REGIONS: [RegExp, string[]][] = [
  [/\b(apac|asia[- ]pacific|asia)\b/i, ["IN", "PK", "BD", "LK", "SG", "MY", "AU", "KZ"]], [/\bsouth asia\b/i, ["IN", "PK", "BD", "LK"]],
  [/\b(emea|europe|european union)\b/i, ["DE", "GB", "FR", "NL", "PL", "IE", "UA", "RU", "TR"]], [/\b(mena|middle east|gulf|gcc)\b/i, ["AE", "SA", "QA", "KW", "BH", "OM", "EG"]],
  [/\bnorth america\b/i, ["US", "CA"]],
];
export const ALL_CODES = COUNTRIES.map((c) => c.code);
export function remoteCountries(loc: string, remote: boolean, ccs: Iterable<string>): string[] {
  if (!remote) return [];
  const out = new Set<string>(ccs);
  if (WORLD.test(loc)) ALL_CODES.forEach((c) => out.add(c));
  for (const [re, list] of REGIONS) if (re.test(loc)) list.forEach((c) => out.add(c));
  return [...out].filter((c) => ALL_CODES.includes(c));
}

/**
 * The longest notice period an employer says it accepts, in days: "immediate joiners only" = 0, "notice period up to 30 days" = 30,
 * "max 2 months notice" = 60, "30-60 days notice" = 60. Null when the posting says nothing (most do not).
 */
export function noticeOf(text: string | undefined): number | null {
  const t = (text ?? "").slice(0, 8000).toLowerCase(); if (!t) return null;
  const days = (n: string, unit: string) => Math.round(Number(n) * (/^month/.test(unit) ? 30 : /^week/.test(unit) ? 7 : 1));
  const UNIT = "(days?|weeks?|months?)";
  let m = new RegExp(`notice(?: period)?\\s*(?:of|is|:|-)?\\s*(?:up ?to|upto|max(?:imum)?(?: of)?|within|less than|not more than|no more than|<=?|only)\\s*(\\d{1,3})\\s*${UNIT}`).exec(t)
    ?? new RegExp(`(?:up ?to|upto|max(?:imum)?(?: of)?|within|less than|not more than|no more than)\\s*(\\d{1,3})\\s*${UNIT}\\s*(?:of )?notice`).exec(t);
  if (m) return Math.min(180, days(m[1], m[2]));
  m = new RegExp(`notice(?: period)?\\s*(?:of|is|:|-)?\\s*(\\d{1,3})\\s*(?:-|–|to)\\s*(\\d{1,3})\\s*${UNIT}`).exec(t);
  if (m) return Math.min(180, days(m[2], m[3]));
  m = new RegExp(`(\\d{1,3})\\s*(?:-|–|to)\\s*(\\d{1,3})\\s*${UNIT}\\s*notice`).exec(t);
  if (m) return Math.min(180, days(m[2], m[3]));
  m = new RegExp(`(\\d{1,3})\\s*${UNIT}\\s*(?:of )?notice|notice(?: period)?\\s*(?:of|is|:|-)?\\s*(\\d{1,3})\\s*${UNIT}`).exec(t);
  if (m) return Math.min(180, m[1] ? days(m[1], m[2]) : days(m[3], m[4]));
  if (/immediate(?:ly)?\s+(?:joiners?|joining)\s*(?:only|required|needed|must)|only\s+immediate\s+joiners?|immediate joiners? (?:are )?(?:required|needed)|urgent(?:ly)? (?:hiring|required) immediate/.test(t)) return 0;
  if (/immediate(?:ly)?\s+(?:joiners?|joining)|can join immediately|available immediately/.test(t)) return 15; // "immediate joiners preferred": a preference, up to ~2 weeks is fine
  return null;
}
/** What a candidate typed as their notice period: 30, "30 days", "2 months", "immediate", "serving notice" (= unknown, treated as 30). */
export function parseNotice(v: string): number | null {
  const t = v.trim().toLowerCase(); if (!t) return null;
  if (/^(immediate(ly)?|now|none|0)$/.test(t)) return 0;
  const m = /^(\d{1,3})\s*(days?|d|weeks?|w|months?|m)?$/.exec(t); if (!m) return /serving/.test(t) ? 30 : null;
  const n = Number(m[1]), u = m[2] ?? "days";
  return Math.min(365, /^m/.test(u) ? n * 30 : /^w/.test(u) ? n * 7 : n);
}

/** postedAt older than this, or a validThrough in the past, means the posting is not fresh. */
export function isStale(postedAt: string | undefined, validThrough: string | undefined, maxAgeDays: number, now = Date.now()): boolean {
  const v = Date.parse(validThrough ?? ""); if (Number.isFinite(v) && v < now) return true;
  const p = Date.parse(postedAt ?? ""); return Number.isFinite(p) && p < now - maxAgeDays * 86_400_000;
}
