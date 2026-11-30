import { readFile } from "node:fs/promises";
import { config } from "./config.js";
import { k, redis } from "./redis.js";

/** Companies the crawler visits. Stored in Redis (hash `co`): field = key like "greenhouse:stripe" or "name:acme". */
export interface Company { key: string; name: string; careersUrl?: string; atsType?: string; atsToken?: string; locations?: string[]; lastCrawled?: string; lastStatus?: string; jobCount?: number }
const keyOf = (c: { name: string; atsType?: string; atsToken?: string }) => (c.atsType && c.atsToken ? `${c.atsType}:${c.atsToken}`.toLowerCase() : `name:${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`);

export async function upsertCompany(c: Omit<Company, "key">): Promise<Company> {
  const key = keyOf(c);
  const old = await getCompany(key);
  const merged: Company = { ...old, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)), key } as Company;
  await redis.hset(k("co"), key, JSON.stringify(merged));
  return merged;
}
export async function getCompany(key: string): Promise<Company | null> { const s = await redis.hget(k("co"), key); return s ? JSON.parse(s) : null; }
export async function listCompanies(): Promise<Company[]> { return Object.values(await redis.hgetall(k("co"))).map((s) => JSON.parse(s) as Company); }
export const companyCount = () => redis.hlen(k("co"));
export async function markCrawled(key: string, status: string, jobCount: number) {
  const c = await getCompany(key); if (!c) return;
  await redis.hset(k("co"), key, JSON.stringify({ ...c, lastCrawled: new Date().toISOString(), lastStatus: status, jobCount }));
}
/** Register a discovered public job board. Returns true if it is new. */
export async function addBoard(type: string, token: string): Promise<boolean> {
  const key = `${type}:${token}`.toLowerCase();
  if (await redis.hexists(k("co"), key)) return false;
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
