import { readFile } from "node:fs/promises";
import { config } from "./config.js";
import { query } from "./db.js";

/** Companies the crawler visits. Stored in the `companies` table: key like "greenhouse:stripe" or "name:acme". */
export interface Company { key: string; name: string; careersUrl?: string; atsType?: string; atsToken?: string; locations?: string[]; lastCrawled?: string; lastStatus?: string; jobCount?: number }
const keyOf = (c: { name: string; atsType?: string; atsToken?: string }) => (c.atsType && c.atsToken ? `${c.atsType}:${c.atsToken}`.toLowerCase() : `name:${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`);

const save = (c: Company) => query(`INSERT INTO companies (key, data) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data`, [c.key, JSON.stringify(c)]);

export async function upsertCompany(c: Omit<Company, "key">): Promise<Company> {
  const key = keyOf(c);
  const old = await getCompany(key);
  const merged: Company = { ...old, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)), key } as Company;
  await save(merged);
  return merged;
}
export async function getCompany(key: string): Promise<Company | null> { const r = await query<{ data: Company }>(`SELECT data FROM companies WHERE key = $1`, [key]); return r.rows[0]?.data ?? null; }
export async function listCompanies(): Promise<Company[]> { return (await query<{ data: Company }>(`SELECT data FROM companies`)).rows.map((r) => r.data); }
export async function companyCount(): Promise<number> { return Number((await query(`SELECT count(*) AS n FROM companies`)).rows[0].n); }
export async function deleteCompany(key: string): Promise<boolean> { return ((await query(`DELETE FROM companies WHERE key = $1`, [key])).rowCount ?? 0) > 0; }
export async function markCrawled(key: string, status: string, jobCount: number) {
  await query(`UPDATE companies SET data = data || $2::jsonb WHERE key = $1`, [key, JSON.stringify({ lastCrawled: new Date().toISOString(), lastStatus: status, jobCount })]);
}
/** Register a discovered public job board. Returns true if it is new. */
export async function addBoard(type: string, token: string): Promise<boolean> {
  const key = `${type}:${token}`.toLowerCase();
  if (await getCompany(key)) return false;
  const name = token.split("|")[0].replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  await upsertCompany({ name, atsType: type, atsToken: token });
  return true;
}

/** `Name` | `Name | https://careers-url` | `Name | https://careers-url | Delhi,Noida` : lines of seeds/companies.txt */
export function parseSeedLine(line: string) {
  const t = line.replace(/^\s*#.*$/, "").replace(/\s#\s.*$/, "").trim();
  if (!t) return null;
  const [name, ...rest] = t.split("|").map((s) => s.trim());
  if (!name) return null;
  const url = rest.find((r) => /^https?:\/\//i.test(r));
  const locations = rest.filter((r) => r && r !== url).join(",").split(",").map((s) => s.trim()).filter(Boolean);
  return { name, url, locations };
}
export async function loadSeedFile(files = config.companiesFile): Promise<number> {
  let n = 0;
  for (const file of files.split(",").map((f) => f.trim()).filter(Boolean)) { // several files allowed: seeds/companies.txt,seeds/india-companies.txt
    let text = ""; try { text = await readFile(file, "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) { const s = parseSeedLine(line); if (!s) continue; await upsertCompany({ name: s.name, careersUrl: s.url, locations: s.locations.length ? s.locations : undefined }); n++; }
  }
  return n;
}
