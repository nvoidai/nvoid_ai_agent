/** Job-title understanding: synonyms, spelling variants, weighted matching. */
const PHRASES: [RegExp, string][] = [
  [/\bback[\s-]?end\b/g, "backend"], [/\bfront[\s-]?end\b/g, "frontend"], [/\bfull[\s-]?stack\b/g, "fullstack"],
  [/\bc\+\+/g, "cpp"], [/\bc#/g, "csharp"], [/\.net\b/g, "dotnet"], [/\bdot net\b/g, "dotnet"],
  [/\bnode\.?\s?js\b/g, "nodejs"], [/\breact\.?\s?js\b/g, "reactjs"], [/\bnext\.?\s?js\b/g, "nextjs"], [/\bvue\.?\s?js\b/g, "vuejs"],
  [/\bspring[\s-]?boot\b/g, "springboot"], [/\bui\s?\/\s?ux\b/g, "uiux"], [/\bdev[\s-]?ops\b/g, "devops"],
  [/\bmachine learning\b/g, "ml"], [/\bartificial intelligence\b/g, "ai"],
  [/\bquality assurance\b/g, "qa"], [/\bhuman resources?\b/g, "hr"], [/\bbusiness development\b/g, "bizdev"],
  [/\bdigital marketing\b/g, "digitalmarketing"],
];
export function foldText(s: string): string {
  let t = s.toLowerCase();
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  return t.replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
}

const SYN_GROUPS: string[][] = [
  ["developer", "engineer", "programmer", "sde", "swe", "coder", "development"],
  ["qa", "sdet", "tester", "testing"],
  ["devops", "sre", "reliability"],
  ["recruiter", "talent", "recruitment"],
  ["bizdev", "sales"],
  ["ml", "ai"],
];
const GENERIC = new Set(SYN_GROUPS[0].concat(["associate", "executive", "specialist", "consultant", "professional", "officer"]));
const STOP = new Set(["a", "an", "the", "and", "or", "of", "in", "at", "for", "to", "with", "jr", "sr", "senior", "junior", "lead", "i", "ii", "iii"]);

export const tokens = (s: string) => foldText(s).split(" ").filter((t) => t && !STOP.has(t));
export function expand(t: string): string[] {
  return SYN_GROUPS.find((g) => g.includes(t)) ?? [t];
}
export const isGeneric = (t: string) => GENERIC.has(t);

export interface QueryTerm { token: string; options: string[]; weight: number }
export function queryTerms(query: string): QueryTerm[] {
  const seen = new Set<string>();
  const out: QueryTerm[] = [];
  for (const t of tokens(query)) {
    const options = expand(t);
    if (seen.has(options[0])) continue;
    seen.add(options[0]);
    out.push({ token: t, options, weight: isGeneric(t) ? 0.5 : 1 });
  }
  return out;
}

/** 0..1 how well a job title (and, weaker, its description) fits the searched title. */
export function relevance(query: string, title: string, description = ""): number {
  const terms = queryTerms(query);
  if (!terms.length) return 0;
  const t = new Set(tokens(title));
  const d = new Set(tokens(description.slice(0, 3000)));
  let got = 0, total = 0;
  for (const q of terms) {
    total += q.weight;
    if (q.options.some((o) => t.has(o))) got += q.weight;
    else if (!isGeneric(q.token) && q.options.some((o) => d.has(o))) got += q.weight * 0.6;
  }
  let score = got / total;
  if (foldText(title).includes(foldText(query))) score = Math.min(1, score + 0.1);
  return score;
}
