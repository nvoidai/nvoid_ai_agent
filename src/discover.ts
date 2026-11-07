import { readFile } from "node:fs/promises";
import { ATS_TYPES, probeAts } from "./crawl/ats.js";
import { upsertCompany } from "./db.js";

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

/** Bulk-add companies by name (comma list, or a .txt file with one name per line). */
export async function seedCompanies(input: string, locations: string[] = []) {
  const names = (input.endsWith(".txt") ? (await readFile(input, "utf8")).split(/\r?\n/) : input.split(","))
    .map((s) => s.replace(/#.*/, "").trim()).filter(Boolean);
  const added: string[] = [], missing: string[] = [];
  for (const name of names) {
    const ats = await probeCompany(name);
    if (ats) { upsertCompany({ name, atsType: ats.type, atsToken: ats.token, locations }); added.push(`${name} (${ats.type}:${ats.token})`); }
    else missing.push(name);
  }
  return { added, missing };
}
