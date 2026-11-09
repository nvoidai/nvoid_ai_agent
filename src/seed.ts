import { readFile } from "node:fs/promises";
import { ATS_TYPES, probeAts } from "./crawl/ats.js";
import { listCompanies, upsertCompany } from "./db.js";

export function slugs(name: string): string[] {
  const base = name.toLowerCase().replace(/\b(inc|ltd|pvt|llc|technologies|technology|labs|private|limited|india|software|systems)\b\.?/g, "").replace(/[^a-z0-9 ]/g, "").trim();
  return [...new Set([base.replace(/\s+/g, ""), base.replace(/\s+/g, "-"), name.toLowerCase().replace(/[^a-z0-9]/g, "")])].filter(Boolean);
}

/** Which public job board (if any) does this company publish on? Probes likely slugs. No key needed. */
export async function probeCompany(name: string) {
  for (const slug of slugs(name))
    for (const type of ATS_TYPES) if (await probeAts(type, slug)) return { type, token: slug };
  return undefined;
}

export interface SeedLine { name: string; url?: string; locations: string[] }
/** `Name`  |  `Name | https://careers-url`  |  `Name | https://careers-url | Delhi,Noida`  |  `Name | Delhi` */
export function parseSeedLine(line: string): SeedLine | null {
  const t = line.replace(/^\s*#.*$/, "").replace(/\s#\s.*$/, "").trim();
  if (!t) return null;
  const [name, ...rest] = t.split("|").map((s) => s.trim());
  if (!name) return null;
  const url = rest.find((r) => /^https?:\/\//i.test(r));
  const locs = rest.filter((r) => r && r !== url).join(",").split(",").map((s) => s.trim()).filter(Boolean);
  return { name, url, locations: locs };
}

/**
 * Load companies from a text file (or a comma list) into the database.
 * Companies that already have a source are skipped. Others are probed on public job boards; if none matches
 * they are still stored and reported, so you can add their careers URL to the file.
 */
export async function seedCompanies(input: string, defaultLocations: string[] = []) {
  const lines = input.endsWith(".txt") ? (await readFile(input, "utf8")).split(/\r?\n/) : input.split(",");
  const known = new Map(listCompanies().map((c) => [c.name.toLowerCase(), c]));
  const added: string[] = [], missing: string[] = [];
  let existing = 0;
  for (const raw of lines) {
    const s = parseSeedLine(raw);
    if (!s) continue;
    const locations = s.locations.length ? s.locations : defaultLocations;
    const have = known.get(s.name.toLowerCase());
    if (s.url) {
      if (have?.careers_url === s.url) { existing++; continue; } // unchanged line: nothing to do
      upsertCompany({ name: s.name, careersUrl: s.url, locations }); added.push(`${s.name} (careers page)`); continue;
    }
    if (have && (have.careers_url || have.ats_type)) { existing++; continue; }
    const ats = await probeCompany(s.name);
    if (ats) { upsertCompany({ name: s.name, atsType: ats.type, atsToken: ats.token, locations }); added.push(`${s.name} (${ats.type}:${ats.token})`); }
    else { upsertCompany({ name: s.name, locations }); missing.push(s.name); }
  }
  return { added, missing, existing };
}
