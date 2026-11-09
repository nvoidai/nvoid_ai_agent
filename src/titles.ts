/** Job-title understanding: synonyms, spelling variants, weighted matching (works for Latin and Cyrillic). */
const PHRASES: [RegExp, string][] = [
  [/\bback[\s-]?end\b/g, "backend"], [/\bfront[\s-]?end\b/g, "frontend"], [/\bfull[\s-]?stack\b/g, "fullstack"],
  [/\bc\+\+/g, "cpp"], [/\bc#/g, "csharp"], [/\.net\b/g, "dotnet"], [/\bdot net\b/g, "dotnet"],
  [/\bnode\.?\s?js\b/g, "nodejs"], [/\breact\.?\s?js\b/g, "reactjs"], [/\bnext\.?\s?js\b/g, "nextjs"], [/\bvue\.?\s?js\b/g, "vuejs"],
  [/\bspring[\s-]?boot\b/g, "springboot"], [/\bui\s?\/\s?ux\b/g, "uiux"], [/\bdev[\s-]?ops\b/g, "devops"],
  [/\bmachine learning\b/g, "ml"], [/\bartificial intelligence\b/g, "ai"], [/\bquality assurance\b/g, "qa"],
  [/\bhuman resources?\b/g, "hr"], [/\bbusiness development\b/g, "bizdev"], [/\bdigital marketing\b/g, "digitalmarketing"],
  [/\bui ux\b/g, "uiux"], [/\bsap abap\b/g, "sapabap"],
];
export function foldText(s: string): string {
  let t = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  return t.replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}
const TECH: [RegExp, string][] = [[/node\.js/g, "nodejs"], [/next\.js/g, "nextjs"], [/react\.js/g, "reactjs"], [/vue\.js/g, "vuejs"], [/\.net/g, "dotnet"], [/c\+\+/g, "cpp"], [/c#/g, "csharp"]];
/** URL slug: "Node.js Developer" -> nodejs-developer, "UI UX Designer" -> ui-ux-designer */
export function slugify(s: string): string {
  let t = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  for (const [re, to] of TECH) t = t.replace(re, to);
  return t.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

const SYN_GROUPS: string[][] = [
  ["developer", "engineer", "programmer", "sde", "swe", "coder", "development", "dev", "разработчик", "программист", "entwickler", "softwareentwickler"],
  ["qa", "sdet", "tester", "testing"], ["devops", "sre", "reliability"], ["recruiter", "talent", "recruitment"],
  ["bizdev", "sales"], ["ml", "ai"], ["nodejs", "node", "expressjs"], ["reactjs", "react"], ["vuejs", "vue"], ["nextjs", "next"],
  ["javascript", "js"], ["golang", "go"], ["dotnet", "net"], ["springboot", "spring"], ["php", "laravel"],
  ["accountant", "accounts", "bookkeeper"], ["nurse", "nursing"], ["teacher", "tutor", "instructor"],
  ["инженер", "engineer"], ["дизайнер", "designer"], ["менеджер", "manager"], ["аналитик", "analyst"],
];
const GENERIC = new Set(SYN_GROUPS[0].concat(["associate", "executive", "specialist", "consultant", "professional", "officer", "разработчик", "программист", "инженер", "entwickler"]));
const STOP = new Set(["a", "an", "the", "and", "or", "of", "in", "at", "for", "to", "with", "jr", "sr", "senior", "junior", "lead", "i", "ii", "iii", "и", "в", "на"]);

export const tokens = (s: string) => foldText(s).split(" ").filter((t) => t && !STOP.has(t));
export const expand = (t: string): string[] => SYN_GROUPS.find((g) => g.includes(t)) ?? [t];
export const isGeneric = (t: string) => GENERIC.has(t);

export interface QueryTerm { token: string; options: string[]; weight: number }
export function queryTerms(query: string): QueryTerm[] {
  const seen = new Set<string>(), out: QueryTerm[] = [];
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
  const t = new Set(tokens(title)), d = new Set(tokens(description.slice(0, 3000)));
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

/** FTS5 query for the in-memory company-board index. */
export function ftsQueryFor(title: string): string | null {
  const terms = queryTerms(title);
  if (!terms.length) return null;
  return terms.map((t) => "(" + t.options.map((o) => `"${o}"`).join(" OR ") + ")").join(" AND ");
}

// ---- the catalog
import { CATEGORIES } from "./catalog/titles.js";
export interface TitleEntry { name: string; slug: string; category: string; categoryName: string; fallback: string }
export const TITLES: TitleEntry[] = CATEGORIES.flatMap((c) => c.titles.split(";").map((n) => n.trim()).filter(Boolean).map((name) => ({ name, slug: slugify(name), category: c.id, categoryName: c.name, fallback: c.fallback })));
const bySlug = new Map(TITLES.flatMap((t) => [[t.slug, t], [foldText(t.name).replace(/ /g, "-"), t]] as const));

/** Map free text to a catalog title when it clearly means one; unknown titles are accepted as typed. */
export function resolveTitle(input: string): { text: string; entry?: TitleEntry } {
  const text = input.trim().replace(/\s+/g, " ").slice(0, 100);
  const f = foldText(text.replace(/[-_]+/g, " "));
  const exact = bySlug.get(slugify(text)) ?? bySlug.get(f.replace(/\s+/g, "-"));
  if (exact) return { text: exact.name, entry: exact };
  const specific = tokens(f).some((t) => !isGeneric(t));
  if (specific) {
    let best: TitleEntry | undefined, bestScore = 0;
    for (const e of TITLES) {
      const s = relevance(f, e.name);
      if (s > bestScore || (s === bestScore && best && e.name.length < best.name.length)) { best = e; bestScore = s; }
    }
    if (best && bestScore >= 0.95 && tokens(best.name).length <= tokens(f).length + 1) return { text: best.name, entry: best };
  }
  return { text };
}
